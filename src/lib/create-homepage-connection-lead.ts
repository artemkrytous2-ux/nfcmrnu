import { toActivationContactPhone } from "@/lib/activation-plans";
import {
  isHomePurchaseOfferCode,
  resolveHomePurchaseOffer,
  type HomePurchaseOfferCode,
} from "@/lib/home-purchase-offers";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_LEADS = 8;

type LeadRow = {
  id: string;
  contact_phone: string;
  offer_code: string;
  offer_title: string;
  amount_rub: number;
  source_label: string;
  status: string;
  created_at: string;
};

const ipBuckets = new Map<string, number[]>();

export type CreateHomepageConnectionLeadInput = {
  offerCode: unknown;
  contactPhone: unknown;
  idempotencyKey?: unknown;
  clientIp?: string | null;
};

export type CreateHomepageConnectionLeadResult =
  | {
      ok: true;
      leadId: string;
      duplicate: boolean;
      offerCode: HomePurchaseOfferCode;
      offerTitle: string;
      amountRub: number;
    }
  | { ok: false; status: number; message: string; code: string };

export async function createHomepageConnectionLead(
  input: CreateHomepageConnectionLeadInput,
): Promise<CreateHomepageConnectionLeadResult> {
  if (!isHomePurchaseOfferCode(input.offerCode)) {
    return { ok: false, status: 400, message: "Некорректное предложение", code: "invalid_offer" };
  }

  const phone =
    typeof input.contactPhone === "string" ? toActivationContactPhone(input.contactPhone) : null;
  if (!phone) {
    return {
      ok: false,
      status: 400,
      message: "Укажите телефон в формате +7 999 123-45-67",
      code: "invalid_phone",
    };
  }

  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
  if (input.idempotencyKey != null && input.idempotencyKey !== "" && !idempotencyKey) {
    return { ok: false, status: 400, message: "Некорректный ключ запроса", code: "invalid_idempotency" };
  }

  const offer = resolveHomePurchaseOffer(input.offerCode);
  const clientIp = typeof input.clientIp === "string" ? input.clientIp.trim().slice(0, 64) : "";

  if (clientIp && !allowIp(clientIp)) {
    return {
      ok: false,
      status: 429,
      message: "Слишком много заявок. Попробуйте позже или напишите в Telegram.",
      code: "rate_limited",
    };
  }

  const admin = createServiceRoleClient();
  if (!admin) {
    return { ok: false, status: 503, message: "Сервис временно недоступен", code: "unavailable" };
  }

  if (idempotencyKey) {
    const { data: existingByKey, error: byKeyError } = await admin
      .from("homepage_connection_leads")
      .select("id, contact_phone, offer_code, offer_title, amount_rub, source_label, status, created_at")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (byKeyError) {
      return mapDbError(byKeyError.message);
    }
    if (existingByKey) {
      return successFromRow(existingByKey as LeadRow, true);
    }
  }

  const sinceIso = new Date(Date.now() - DEDUPE_WINDOW_MS).toISOString();
  const { data: recent, error: recentError } = await admin
    .from("homepage_connection_leads")
    .select("id, contact_phone, offer_code, offer_title, amount_rub, source_label, status, created_at")
    .eq("contact_phone", phone)
    .eq("offer_code", offer.code)
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(1);

  if (recentError) {
    return mapDbError(recentError.message);
  }
  if (Array.isArray(recent) && recent[0]) {
    return successFromRow(recent[0] as LeadRow, true);
  }

  const { data: inserted, error: insertError } = await admin
    .from("homepage_connection_leads")
    .insert({
      contact_phone: phone,
      offer_code: offer.code,
      offer_title: offer.title,
      amount_rub: offer.amountRub,
      source_label: offer.sourceLabel,
      status: "new",
      client_ip: clientIp || null,
      idempotency_key: idempotencyKey,
    })
    .select("id, contact_phone, offer_code, offer_title, amount_rub, source_label, status, created_at")
    .single();

  if (insertError) {
    if (idempotencyKey && /duplicate|unique/i.test(insertError.message)) {
      const { data: raced } = await admin
        .from("homepage_connection_leads")
        .select("id, contact_phone, offer_code, offer_title, amount_rub, source_label, status, created_at")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (raced) return successFromRow(raced as LeadRow, true);
    }
    return mapDbError(insertError.message);
  }

  if (!inserted) {
    return { ok: false, status: 500, message: "Не удалось сохранить заявку", code: "insert_failed" };
  }

  return successFromRow(inserted as LeadRow, false);
}

function successFromRow(row: LeadRow, duplicate: boolean): CreateHomepageConnectionLeadResult {
  const offerCode = isHomePurchaseOfferCode(row.offer_code) ? row.offer_code : "month_990";
  return {
    ok: true,
    leadId: row.id,
    duplicate,
    offerCode,
    offerTitle: row.offer_title,
    amountRub: row.amount_rub,
  };
}

function normalizeIdempotencyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length < 8 || trimmed.length > 80) return null;
  if (!/^[a-zA-Z0-9._:-]+$/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function allowIp(ip: string) {
  const now = Date.now();
  const prev = (ipBuckets.get(ip) ?? []).filter((ts) => now - ts < IP_WINDOW_MS);
  if (prev.length >= IP_MAX_LEADS) {
    ipBuckets.set(ip, prev);
    return false;
  }
  prev.push(now);
  ipBuckets.set(ip, prev);
  return true;
}

function mapDbError(message: string): CreateHomepageConnectionLeadResult {
  const text = message.toLowerCase();
  if (text.includes("homepage_connection_leads") || text.includes("does not exist") || text.includes("schema cache")) {
    return {
      ok: false,
      status: 503,
      message: "Таблица заявок ещё не подключена. Примените supabase/safe-migrations/71-homepage-connection-leads.sql.",
      code: "table_missing",
    };
  }
  return { ok: false, status: 500, message: "Не удалось сохранить заявку", code: "db_error" };
}
