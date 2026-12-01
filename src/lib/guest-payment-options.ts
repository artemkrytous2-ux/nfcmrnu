import type { SupabaseClient } from "@supabase/supabase-js";

export type GuestPaymentMethod = "on_pickup" | "manual_transfer";

export type GuestPaymentOptions = {
  onPickupEnabled: boolean;
  manualTransferEnabled: boolean;
};

/** Совпадает с default business_payment_settings и SQL 64 при отсутствии строки. */
export const DEFAULT_GUEST_PAYMENT_OPTIONS: GuestPaymentOptions = {
  onPickupEnabled: true,
  manualTransferEnabled: false,
};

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
