/**
 * Local checks: honeypot still rejects non-empty website; empty passes.
 * Does not call network/DB.
 *
 * Run: npx --yes tsx scripts/guest-order-honeypot.check.ts
 */
import { assertGuestOrderHoneypot } from "../src/lib/guest-order-form-guard";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(assertGuestOrderHoneypot("").ok === true, "empty string ok");
assert(assertGuestOrderHoneypot(null).ok === true, "null ok");
assert(assertGuestOrderHoneypot(undefined).ok === true, "undefined ok");
assert(assertGuestOrderHoneypot("   ").ok === true, "whitespace-only ok (trim empty)");

const filled = assertGuestOrderHoneypot("https://spam.example");
assert(filled.ok === false, "non-empty rejected");
if (!filled.ok) {
  assert(filled.status === 400, "status 400");
  assert(filled.message === "Некорректный запрос", "opaque message");
}

assert(assertGuestOrderHoneypot(123 as unknown).ok === false, "non-string rejected");

console.log("guest-order-honeypot.check: OK");
