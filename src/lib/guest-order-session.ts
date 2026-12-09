/**
 * Client-safe helpers for guest order status capability + labels.
 * Never store phone, name, comment, or message text.
 * Do not import server/service-role modules from here.
 *
 * Durable store: prefer localStorage, fall back to sessionStorage on write failure.
 * sessionStorage is also read for migration of older sessions.
 * latest pointer updates only when explicitly requested (new place).
 * idempotencyKey stays local-only — never put it in URL, push, or logs.
 */

export type GuestOrderStatus = "new" | "accepted" | "done" | "issued" | "cancelled";

/** How long a terminal (done/cancelled) tracker stays restorable locally. */
export const GUEST_ORDER_TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000;

export type GuestOrderSessionRecord = {
  slug: string;
  orderId: string;
  idempotencyKey: string;
  orderCode: string;
  /** on_pickup | manual_transfer — без PII. */
  paymentMethod?: "on_pickup" | "manual_transfer" | "";
  /** @deprecated один канал; предпочтите contactChannels. */
  contactChannel?: "telegram" | "max" | "";
  /** Включённые каналы связи с кассиром на момент заказа. */
  contactChannels?: Array<"telegram" | "max">;
  /**
   * Optional hint from place response (ISO). Not authoritative —
   * always refresh cancelAvailableUntil via status API after reload.
   */
  createdAt?: string;
  /** Last known status from place/status poll (local UX only). */
  status?: GuestOrderStatus;
  /**
   * ISO timestamp when the order first became done/cancelled locally.
   * Used for 24h retention; active orders have no TTL.
   */
  terminalAt?: string;
};

export function guestOrderStatusLabel(status: string): string {
  const value = status.trim().toLowerCase();
  if (value === "new") return "Отправлен";
  if (value === "accepted") return "Готовится";
  if (value === "done") return "Готов";
  if (value === "issued") return "Выдан";
  if (value === "cancelled") return "Заказ отменён";
  return "Отправлен";
}

export function normalizeGuestOrderStatus(value: string): GuestOrderStatus | null {
  const status = value.trim().toLowerCase();
  if (
    status === "new" ||
    status === "accepted" ||
    status === "done" ||
    status === "issued" ||
    status === "cancelled"
  ) {
    return status;
  }
  return null;
}

const ORDER_KEY_PREFIX = "nfcmenu:guest-order:";
const LATEST_KEY_PREFIX = "nfcmenu:guest-order-latest:";

export function guestOrderSessionKey(slug: string, orderId: string) {
  return `${ORDER_KEY_PREFIX}${slug.trim().toLowerCase()}:${orderId.trim().toLowerCase()}`;
}

export function guestOrderLatestSessionKey(slug: string) {
  return `${LATEST_KEY_PREFIX}${slug.trim().toLowerCase()}`;
}

export function isGuestOrderTerminalStatus(status: GuestOrderStatus | string | undefined | null) {
  return status === "done" || status === "cancelled";
}

/**
 * Orders that still block a quiet second checkout (warn before placing another).
 * Issued / cancelled are finished for the guest — no warning.
 * «Готов» (done) still counts until cashier marks issued.
 */
export function isGuestOrderActiveForWarning(
  status: GuestOrderStatus | string | undefined | null,
): boolean {
  if (status == null || status === "") return true;
  const value = String(status).trim().toLowerCase();
  return value === "new" || value === "accepted" || value === "done";
}

export function isGuestOrderTerminalRetentionExpired(
  record: Pick<GuestOrderSessionRecord, "status" | "terminalAt">,
  nowMs: number = Date.now(),
): boolean {
  if (!isGuestOrderTerminalStatus(record.status)) return false;
  if (typeof record.terminalAt !== "string") return false;
  const terminalMs = Date.parse(record.terminalAt);
  if (!Number.isFinite(terminalMs)) return false;
  return nowMs - terminalMs >= GUEST_ORDER_TERMINAL_RETENTION_MS;
}

/**
 * Persist a guest order session row.
 * Pass `{ setAsLatest: true }` only when placing a new order.
 * Status updates / deep-link restore must omit it so latest stays put.
 */
export function saveGuestOrderSession(
  record: GuestOrderSessionRecord,
  options?: { setAsLatest?: boolean },
) {
  if (typeof window === "undefined") return;
  const normalized = normalizeRecord(record);
  if (!normalized) return;

  try {
    writeDurable(
      guestOrderSessionKey(normalized.slug, normalized.orderId),
      JSON.stringify(normalized),
    );
    if (options?.setAsLatest === true) {
      writeDurable(guestOrderLatestSessionKey(normalized.slug), normalized.orderId);
    }
  } catch {
    // Quota / private mode — in-memory UI still works; restore is best-effort.
  }
}

/**
 * Merge status (and optional createdAt) into an existing local session.
 * Sets terminalAt the first time status becomes done/cancelled.
 * Does not change the latest pointer.
 * No-op if the session row is missing.
 */
export function updateGuestOrderSessionStatus(
  slug: string,
  orderId: string,
  next: { status: GuestOrderStatus; createdAt?: string | null },
) {
  if (typeof window === "undefined") return;
  const existing = readRecordRaw(slug, orderId);
  if (!existing) return;

  const status = next.status;
  const createdAt =
    typeof next.createdAt === "string" && Number.isFinite(Date.parse(next.createdAt))
      ? new Date(next.createdAt).toISOString()
      : existing.createdAt;

  let terminalAt = existing.terminalAt;
  if (isGuestOrderTerminalStatus(status)) {
    if (!terminalAt || !Number.isFinite(Date.parse(terminalAt))) {
      terminalAt = new Date().toISOString();
    }
  } else {
    terminalAt = undefined;
  }

  saveGuestOrderSession({
    ...existing,
    status,
    ...(createdAt ? { createdAt } : {}),
    ...(terminalAt ? { terminalAt } : {}),
  });
}

export function loadLatestGuestOrderSession(slug: string): GuestOrderSessionRecord | null {
  if (typeof window === "undefined") return null;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!normalizedSlug) return null;

  const latestOrderId = readLatestOrderId(normalizedSlug);
  if (!latestOrderId) return null;
  return loadGuestOrderSession(normalizedSlug, latestOrderId);
}

/**
 * All restorable local sessions for a venue slug (per-order keys already used for durability).
 * Scans localStorage + sessionStorage — no new identity system; guest still proves each
 * order via stored idempotencyKey on the status API.
 * Newest (createdAt / latest pointer) first.
 */
export function listGuestOrderSessions(slug: string): GuestOrderSessionRecord[] {
  if (typeof window === "undefined") return [];
  const normalizedSlug = slug.trim().toLowerCase();
  if (!normalizedSlug) return [];

  const orderIds = new Set<string>();
  const prefix = `${ORDER_KEY_PREFIX}${normalizedSlug}:`;

  collectOrderIdsFromStore(window.localStorage, prefix, orderIds);
  collectOrderIdsFromStore(window.sessionStorage, prefix, orderIds);

  const latest = readLatestOrderId(normalizedSlug);
  if (latest) orderIds.add(latest);

  const records: GuestOrderSessionRecord[] = [];
  for (const orderId of orderIds) {
    const record = loadGuestOrderSession(normalizedSlug, orderId);
    if (record) records.push(record);
  }

  records.sort((a, b) => {
    const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
    if (bMs !== aMs) return bMs - aMs;
    if (latest) {
      if (a.orderId === latest) return -1;
      if (b.orderId === latest) return 1;
    }
    return a.orderId.localeCompare(b.orderId);
  });

  return records;
}

function collectOrderIdsFromStore(
  store: Storage,
  prefix: string,
  into: Set<string>,
) {
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const orderId = key.slice(prefix.length).trim().toLowerCase();
      if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)
      ) {
        into.add(orderId);
      }
    }
  } catch {
    // private mode / disabled storage
  }
}

export function loadGuestOrderSession(slug: string, orderId: string): GuestOrderSessionRecord | null {
  if (typeof window === "undefined") return null;
  const record = readRecordRaw(slug, orderId);
  if (!record) return null;

  // Issued = handed to guest: clear tracker like «Новый заказ» (keep DB row).
  if (record.status === "issued") {
    clearGuestOrderSession(record.slug, record.orderId);
    return null;
  }

  if (isGuestOrderTerminalRetentionExpired(record)) {
    clearGuestOrderSession(record.slug, record.orderId);
    return null;
  }

  // First observation of a terminal status without terminalAt → start 24h window.
  // Do not touch latest (may be a deep-linked older order).
  if (isGuestOrderTerminalStatus(record.status) && !record.terminalAt) {
    const stamped: GuestOrderSessionRecord = {
      ...record,
      terminalAt: new Date().toISOString(),
    };
    saveGuestOrderSession(stamped);
    return stamped;
  }

  return record;
}

export function clearGuestOrderSession(slug: string, orderId: string) {
  if (typeof window === "undefined") return;
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedOrderId = orderId.trim().toLowerCase();
  if (!normalizedSlug || !normalizedOrderId) return;

  const orderKey = guestOrderSessionKey(normalizedSlug, normalizedOrderId);
  const latestKey = guestOrderLatestSessionKey(normalizedSlug);
  removeDurable(orderKey);

  const latest = readLatestOrderId(normalizedSlug);
  if (latest && latest.toLowerCase() === normalizedOrderId) {
    removeDurable(latestKey);
  } else {
    // Still drop legacy session latest if it pointed here.
    try {
      const sessionLatest = window.sessionStorage.getItem(latestKey);
      if (sessionLatest && sessionLatest.toLowerCase() === normalizedOrderId) {
        window.sessionStorage.removeItem(latestKey);
      }
    } catch {
      // ignore
    }
  }
}

function readRecordRaw(slug: string, orderId: string): GuestOrderSessionRecord | null {
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedOrderId = orderId.trim().toLowerCase();
  if (!normalizedSlug || !normalizedOrderId) return null;

  try {
    const raw = readDurable(guestOrderSessionKey(normalizedSlug, normalizedOrderId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuestOrderSessionRecord>;
    return normalizeRecord({
      ...parsed,
      slug: normalizedSlug,
      orderId: normalizedOrderId,
    });
  } catch {
    return null;
  }
}

function normalizeRecord(record: Partial<GuestOrderSessionRecord>): GuestOrderSessionRecord | null {
  if (
    typeof record.slug !== "string" ||
    typeof record.orderId !== "string" ||
    typeof record.idempotencyKey !== "string" ||
    typeof record.orderCode !== "string"
  ) {
    return null;
  }

  const slug = record.slug.trim().toLowerCase();
  const orderId = record.orderId.trim().toLowerCase();
  const idempotencyKey = record.idempotencyKey.trim().toLowerCase();
  const orderCode = record.orderCode.trim();
  if (!slug || !orderId || !idempotencyKey || !orderCode) return null;

  const paymentMethod =
    record.paymentMethod === "on_pickup" || record.paymentMethod === "manual_transfer"
      ? record.paymentMethod
      : "";
  const contactChannels = normalizeContactChannels(record.contactChannels, record.contactChannel);
  const contactChannel = contactChannels[0] ?? "";
  const createdAt =
    typeof record.createdAt === "string" && Number.isFinite(Date.parse(record.createdAt))
      ? new Date(record.createdAt).toISOString()
      : undefined;
  const status =
    typeof record.status === "string" ? normalizeGuestOrderStatus(record.status) ?? undefined : undefined;
  const terminalAt =
    typeof record.terminalAt === "string" && Number.isFinite(Date.parse(record.terminalAt))
      ? new Date(record.terminalAt).toISOString()
      : undefined;

  return {
    slug,
    orderId,
    idempotencyKey,
    orderCode,
    paymentMethod,
    contactChannel,
    contactChannels,
    ...(createdAt ? { createdAt } : {}),
    ...(status ? { status } : {}),
    ...(terminalAt ? { terminalAt } : {}),
  };
}

function normalizeContactChannels(
  channels: unknown,
  legacy: unknown,
): Array<"telegram" | "max"> {
  const list: Array<"telegram" | "max"> = [];
  if (Array.isArray(channels)) {
    for (const value of channels) {
      if (value === "telegram" || value === "max") {
        if (!list.includes(value)) list.push(value);
      }
    }
  }
  if (list.length === 0 && (legacy === "telegram" || legacy === "max")) {
    list.push(legacy);
  }
  return list;
}

function readLatestOrderId(slug: string): string | null {
  const key = guestOrderLatestSessionKey(slug);
  const raw = readDurable(key);
  if (!raw) return null;
  const orderId = raw.trim().toLowerCase();
  return orderId || null;
}

/** Prefer localStorage; migrate from sessionStorage when found. */
function readDurable(key: string): string | null {
  try {
    const local = window.localStorage.getItem(key);
    if (local != null) {
      try {
        window.sessionStorage.removeItem(key);
      } catch {
        // ignore
      }
      return local;
    }
  } catch {
    // fall through to session
  }

  try {
    const session = window.sessionStorage.getItem(key);
    if (session == null) return null;
    try {
      window.localStorage.setItem(key, session);
      window.sessionStorage.removeItem(key);
    } catch {
      // Keep using session value if local write fails (private mode).
    }
    return session;
  } catch {
    return null;
  }
}

/**
 * Write local first; on failure fall back to sessionStorage.
 * Only drop the session copy after a successful local write.
 * Returns false if both stores reject the write.
 */
function writeDurable(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
    return true;
  } catch {
    // quota / disabled / private mode
  }

  try {
    window.sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeDurable(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}
