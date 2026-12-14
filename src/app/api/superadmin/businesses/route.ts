import { syncBusinessCoverageState } from "@/lib/business-coverage";
import { businessKindForCreate } from "@/lib/business-kind";
import {
  daysRemaining,
  isSubscriptionPlanCode,
  loadBusinessSubscriptionSummary,
  subscriptionStatusLabel,
} from "@/lib/subscription-lifecycle";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

type BusinessRow = {
  id: string;
  name: string;
  slug: string;
  status: string;
  address: string | null;
  owner_id: string | null;
  is_blocked: boolean;
  is_archived: boolean;
};

type SubscriptionRow = {
  business_id: string;
  plan_code: string;
  ends_at: string;
  status: string;
};

export async function GET(request: Request) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const { data, error } = await access.supabase
    .from("businesses")
    .select("id, name, slug, status, address, owner_id, is_blocked, is_archived, created_at")
    .order("created_at", { ascending: false });

  if (error || !Array.isArray(data)) {
    return Response.json({ ok: false, status: "error" }, { status: 500 });
  }

  const ids = data.map((row) => row.id as string);
  const subByBusiness = new Map<string, ReturnType<typeof toSubscriptionSummary>>();

  if (ids.length > 0) {
    const { data: subs } = await access.supabase
      .from("business_subscriptions")
      .select("business_id, plan_code, ends_at, status")
      .in("business_id", ids)
      .order("ends_at", { ascending: false });

    if (Array.isArray(subs)) {
      for (const row of subs as SubscriptionRow[]) {
        if (subByBusiness.has(row.business_id)) continue;
        subByBusiness.set(row.business_id, toSubscriptionSummary(row));
      }
    }
  }

  // Archive sync только для enforced (grant / история подписок). Legacy active без подписки не трогаем.
  const rows = data as BusinessRow[];
  const admin = access.supabase;
  await Promise.all(
    rows.map(async (row) => {
      const snapshot = await syncBusinessCoverageState(admin, row.id);
      row.is_archived = snapshot.isArchived;
      if (snapshot.summary && !subByBusiness.has(row.id)) {
        subByBusiness.set(row.id, {
          planCode: snapshot.summary.planCode,
          endsAt: snapshot.summary.endsAt,
          status: snapshot.summary.status,
          daysRemaining: snapshot.summary.daysRemaining,
          statusLabel: subscriptionStatusLabel(
            snapshot.summary.status,
            snapshot.summary.endsAt,
            snapshot.summary.planCode,
          ),
        });
      }
    }),
  );

  return Response.json({
    ok: true,
    businesses: rows.map((row) => ({
      ...toBusiness(row),
      subscription: subByBusiness.get(row.id) ?? null,
    })),
  });
}

export async function POST(request: Request) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const body = (await request.json().catch(() => null)) as { name?: unknown; slug?: unknown; kind?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
  const kind = businessKindForCreate(body && "kind" in body ? body.kind : undefined);
  const invalid = validateDraft(name, slug);
  if (invalid) {
    return Response.json({ ok: false, status: "invalid", message: invalid }, { status: 400 });
  }
  if (!kind) {
    return Response.json({ ok: false, status: "invalid", message: "Выберите тип сайта" }, { status: 400 });
  }

  // Атомарно: business + trial_14 в одной транзакции (RPC). Без trial заведение не создаётся.
  const admin = createServiceRoleClient();
  if (!admin) {
    return Response.json(
      { ok: false, status: "error", message: "Сервер временно недоступен (service_role)" },
      { status: 503 },
    );
  }

  const { data: userData } = await access.supabase.auth.getUser();
  const { data: created, error: createError } = await admin.rpc("create_business_with_trial", {
    p_name: name,
    p_slug: slug,
    p_kind: kind,
    p_actor_user_id: userData.user?.id ?? null,
  });

  if (createError) {
    const text = (createError.message ?? "").toLowerCase();
    if (
      text.includes("create_business_with_trial") ||
      text.includes("schema cache") ||
      text.includes("does not exist")
    ) {
      return Response.json(
        {
          ok: false,
          status: "migration_required",
          message: "Примените supabase/safe-migrations/81-trial-14-final.sql",
        },
        { status: 503 },
      );
    }
    return Response.json(
      { ok: false, status: "error", message: "Не удалось создать заведение" },
      { status: 500 },
    );
  }

  const payload = created && typeof created === "object" ? (created as Record<string, unknown>) : null;
  if (!payload || payload.ok !== true || typeof payload.business_id !== "string") {
    const status = typeof payload?.status === "string" ? payload.status : "error";
    const message =
      typeof payload?.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : "Не удалось создать заведение с пробным периодом";
    const http = status === "invalid" ? 400 : status === "already_used" || status === "conflict" ? 409 : 500;
    return Response.json({ ok: false, status, message }, { status: http });
  }

  const businessId = payload.business_id;
  await syncBusinessCoverageState(admin, businessId);

  const refreshed = await admin
    .from("businesses")
    .select("id, name, slug, status, address, owner_id, is_blocked, is_archived")
    .eq("id", businessId)
    .maybeSingle();
  if (!refreshed.data?.id) {
    return Response.json(
      { ok: false, status: "error", message: "Заведение создано, но не удалось прочитать результат" },
      { status: 500 },
    );
  }

  const row = refreshed.data as BusinessRow;
  // Fail-closed: без активной подписки не считаем создание успешным.
  const summary = await loadBusinessSubscriptionSummary(admin, businessId);
  if (!summary || summary.status !== "active" || summary.daysRemaining <= 0) {
    await admin.from("businesses").update({ is_archived: true, status: "draft" }).eq("id", businessId);
    return Response.json(
      {
        ok: false,
        status: "error",
        message: "Пробный период не активирован — доступ закрыт. Повторите создание.",
      },
      { status: 500 },
    );
  }

  return Response.json({
    ok: true,
    trialStarted: true,
    business: {
      ...toBusiness(row),
      subscription: {
        planCode: summary.planCode,
        endsAt: summary.endsAt,
        status: summary.status,
        daysRemaining: summary.daysRemaining,
        statusLabel: subscriptionStatusLabel(summary.status, summary.endsAt, summary.planCode),
      },
    },
  });
}

function validateDraft(name: string, slug: string) {
  if (!name) return "Введите название";
  if (name.length > 120) return "Название не длиннее 120 символов";
  if (!slug) return "Введите адрес страницы";
  if (!slugPattern.test(slug)) {
    return "Адрес страницы может содержать только строчные латинские буквы, цифры и дефис";
  }
  return null;
}

function toBusiness(row: BusinessRow) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    address: typeof row.address === "string" ? row.address.trim() : "",
    hasOwner: row.owner_id !== null,
    isBlocked: row.is_blocked === true,
    isArchived: row.is_archived === true,
  };
}

function toSubscriptionSummary(row: SubscriptionRow) {
  const remaining = daysRemaining(row.ends_at);
  const status =
    row.status === "cancelled"
      ? "cancelled"
      : row.status === "expired" || remaining <= 0
        ? "expired"
        : "active";
  const planCode = isSubscriptionPlanCode(row.plan_code) ? row.plan_code : null;
  return {
    planCode,
    endsAt: row.ends_at,
    status,
    daysRemaining: remaining,
    statusLabel: subscriptionStatusLabel(status, row.ends_at, planCode),
  };
}
