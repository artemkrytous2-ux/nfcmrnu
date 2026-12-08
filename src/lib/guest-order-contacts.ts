/**
 * Device-local guest name + phone for reorders, keyed by venue slug.
 *
 * Separate from guest-order-session (order tracker). Clearing the tracker
 * (issued / «Новый заказ») must not touch these contacts.
 *
 * Client-only. No server profile, no cross-device sync, never put phone in URL/logs.
 */

import { formatPhone, phoneDigits } from "@/lib/order";

export type GuestOrderContacts = {
  name: string;
  /** Display form (+7 …), same as the checkout phone field. */
  phone: string;
};

const CONTACTS_KEY_PREFIX = "nfcmenu:guest-contacts:";

/** Max length aligned with orders.customer_name CHECK (2…80). */
const NAME_MAX = 80;
const NAME_MIN = 2;

export function guestOrderContactsKey(slug: string) {
  return `${CONTACTS_KEY_PREFIX}${slug.trim().toLowerCase()}`;
}

/**
 * Validate + normalize contacts for storage / restore.
 * Returns null if missing, corrupt, or failing the same bar as checkout.
 */
export function normalizeGuestOrderContacts(raw: unknown): GuestOrderContacts | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.name !== "string" || typeof row.phone !== "string") return null;

  const name = row.name.trim().replace(/\s+/g, " ");
  if (name.length < NAME_MIN || name.length > NAME_MAX) return null;

  const phone = formatPhone(row.phone);
  if (phoneDigits(phone).length < 11) return null;

  return { name, phone };
}

export function loadGuestOrderContacts(slug: string): GuestOrderContacts | null {
  if (typeof window === "undefined") return null;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!normalizedSlug) return null;

  try {
    const raw = readDurable(guestOrderContactsKey(normalizedSlug));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    const contacts = normalizeGuestOrderContacts(parsed);
    if (!contacts) {
      // Drop corrupt / outdated payload so the form stays empty (first-order UX).
      removeDurable(guestOrderContactsKey(normalizedSlug));
      return null;
    }
    return contacts;
  } catch {
    return null;
  }
}

/**
 * Persist contacts only after a successful place-order response.
 * Overwrites previous values for this slug on this device.
 */
export function saveGuestOrderContacts(
  slug: string,
  input: { name: string; phone: string },
): boolean {
  if (typeof window === "undefined") return false;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!normalizedSlug) return false;

  const contacts = normalizeGuestOrderContacts(input);
  if (!contacts) return false;

  try {
    return writeDurable(guestOrderContactsKey(normalizedSlug), JSON.stringify(contacts));
  } catch {
    return false;
  }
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
    // fall through
  }

  try {
    const session = window.sessionStorage.getItem(key);
    if (session == null) return null;
    try {
      window.localStorage.setItem(key, session);
      window.sessionStorage.removeItem(key);
    } catch {
      // Keep session value if local write fails.
    }
    return session;
  } catch {
    return null;
  }
}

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
    // quota / private mode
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
