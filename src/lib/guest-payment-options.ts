import type { SupabaseClient } from "@supabase/supabase-js";

export type GuestPaymentMethod = "on_pickup" | "manual_transfer";

export type GuestPaymentOptions = {
  onPickupEnabled: boolean;
  manualTransferEnabled: boolean;
};

/** Публичные реквизиты перевода для гостя (не секреты провайдера). */
export type PublicTransferDetails = {
  account: string;
  bank: string;
  recipientName: string;
  instructions: string;
};

/** Совпадает с default business_payment_settings и SQL 64 при отсутствии строки. */
export const DEFAULT_GUEST_PAYMENT_OPTIONS: GuestPaymentOptions = {
  onPickupEnabled: true,
  manualTransferEnabled: false,
};

export const MANUAL_TRANSFER_ACCOUNT_MAX = 80;
export const MANUAL_TRANSFER_BANK_MAX = 120;
export const MANUAL_TRANSFER_RECIPIENT_MAX = 80;
export const MANUAL_TRANSFER_INSTRUCTIONS_MAX = 2000;

export const guestPaymentMethodLabel: Record<GuestPaymentMethod, string> = {
  manual_transfer: "Перевод",
  on_pickup: "Оплата при получении",
};

export function enabledGuestPaymentMethods(options: GuestPaymentOptions): GuestPaymentMethod[] {
  const list: GuestPaymentMethod[] = [];
  if (options.manualTransferEnabled) list.push("manual_transfer");
  if (options.onPickupEnabled) list.push("on_pickup");
  return list;
}

export function paymentOptionsFromSettingsRow(
  row: {
    on_pickup_enabled?: boolean | null;
    manual_transfer_enabled?: boolean | null;
  } | null,
): GuestPaymentOptions {
  if (!row) return { ...DEFAULT_GUEST_PAYMENT_OPTIONS };
  return {
    onPickupEnabled: row.on_pickup_enabled !== false,
    manualTransferEnabled: row.manual_transfer_enabled === true,
  };
}

export function publicTransferDetailsFromSettingsRow(
  row: {
    manual_transfer_enabled?: boolean | null;
    manual_transfer_account?: string | null;
    manual_transfer_bank?: string | null;
    manual_transfer_recipient_name?: string | null;
    manual_transfer_instructions?: string | null;
  } | null,
): PublicTransferDetails | null {
  if (!row || row.manual_transfer_enabled !== true) return null;
  const account =
    typeof row.manual_transfer_account === "string"
      ? row.manual_transfer_account.trim().slice(0, MANUAL_TRANSFER_ACCOUNT_MAX)
      : "";
  const bank =
    typeof row.manual_transfer_bank === "string"
      ? row.manual_transfer_bank.trim().slice(0, MANUAL_TRANSFER_BANK_MAX)
      : "";
  const recipientName =
    typeof row.manual_transfer_recipient_name === "string"
      ? row.manual_transfer_recipient_name.trim().slice(0, MANUAL_TRANSFER_RECIPIENT_MAX)
      : "";
  const instructions =
    typeof row.manual_transfer_instructions === "string"
      ? row.manual_transfer_instructions.trim().slice(0, MANUAL_TRANSFER_INSTRUCTIONS_MAX)
      : "";
  if (!account && !bank && !recipientName && !instructions) return null;
  return { account, bank, recipientName, instructions };
}

/** null — способ не выбран / оба выключены; "invalid" — мусор или online. */
export function normalizeGuestPaymentMethod(
  raw: unknown,
): GuestPaymentMethod | null | "invalid" {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return "invalid";
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (value === "on_pickup" || value === "manual_transfer") return value;
  return "invalid";
}

export async function loadGuestPaymentOptionsForBusiness(
  admin: SupabaseClient,
  businessId: string,
): Promise<GuestPaymentOptions> {
  const { data, error } = await admin
    .from("business_payment_settings")
    .select("on_pickup_enabled, manual_transfer_enabled")
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    return { ...DEFAULT_GUEST_PAYMENT_OPTIONS };
  }

  return paymentOptionsFromSettingsRow(
    data as {
      on_pickup_enabled?: boolean | null;
      manual_transfer_enabled?: boolean | null;
    } | null,
  );
}

export async function loadPublicTransferDetailsForBusiness(
  admin: SupabaseClient,
  businessId: string,
): Promise<PublicTransferDetails | null> {
  const { data, error } = await admin
    .from("business_payment_settings")
    .select(
      "manual_transfer_enabled, manual_transfer_account, manual_transfer_bank, manual_transfer_recipient_name, manual_transfer_instructions",
    )
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    // Колонки 65 ещё не применены — без падения отдаём null.
    return null;
  }

  return publicTransferDetailsFromSettingsRow(
    data as {
      manual_transfer_enabled?: boolean | null;
      manual_transfer_account?: string | null;
      manual_transfer_bank?: string | null;
      manual_transfer_recipient_name?: string | null;
      manual_transfer_instructions?: string | null;
    } | null,
  );
}
