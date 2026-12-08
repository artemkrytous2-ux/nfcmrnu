/**
 * Local checks for guest contact persist (name/phone per slug).
 * Does not touch DB, network, or production storage.
 *
 * Run: npx --yes tsx scripts/guest-order-contacts.check.ts
 */
import {
  guestOrderContactsKey,
  normalizeGuestOrderContacts,
} from "../src/lib/guest-order-contacts";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(
  guestOrderContactsKey("Sitibro") === "nfcmenu:guest-contacts:sitibro",
  "contacts key is slug-scoped and lowercased",
);
assert(
  guestOrderContactsKey("sitibro") !== guestOrderContactsKey("nfcmenu-demo"),
  "different venues get different keys",
);

const ok = normalizeGuestOrderContacts({
  name: "  Анна  ",
  phone: "89001234567",
});
assert(ok !== null, "valid contacts normalize");
assert(ok?.name === "Анна", "name trimmed");
assert(ok?.phone.startsWith("+7"), "phone formatted");
assert((ok?.phone.replace(/\D/g, "").length ?? 0) === 11, "11 digits");

assert(normalizeGuestOrderContacts(null) === null, "null → null");
assert(normalizeGuestOrderContacts({}) === null, "empty → null");
assert(normalizeGuestOrderContacts({ name: "A", phone: "+7 900 123-45-67" }) === null, "name too short");
assert(
  normalizeGuestOrderContacts({ name: "Анна", phone: "123" }) === null,
  "short phone → null",
);
assert(
  normalizeGuestOrderContacts({ name: "Анна", phone: "+7 900 123-45-67", extra: true }) !== null,
  "extra fields ignored",
);

// Must not share prefix with order-session tracker keys.
assert(
  !guestOrderContactsKey("x").startsWith("nfcmenu:guest-order:"),
  "contacts key distinct from guest-order-session",
);

console.log("guest-order-contacts.check: OK");
