/**
 * Local checks for multi-order guest session helpers.
 * Does not touch DB, network, or production storage.
 *
 * Run: npx --yes tsx scripts/guest-order-multi-tracker.check.ts
 */
import {
  isGuestOrderActiveForWarning,
  isGuestOrderTerminalStatus,
} from "../src/lib/guest-order-session";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

assert(isGuestOrderActiveForWarning("new") === true, "new blocks quiet second order");
assert(isGuestOrderActiveForWarning("accepted") === true, "accepted blocks");
assert(isGuestOrderActiveForWarning("done") === true, "done (ready) still blocks until issued");
assert(isGuestOrderActiveForWarning("issued") === false, "issued does not block");
assert(isGuestOrderActiveForWarning("cancelled") === false, "cancelled does not block");
assert(isGuestOrderActiveForWarning(undefined) === true, "unknown local status treated as active");
assert(isGuestOrderActiveForWarning("") === true, "empty treated as active");

assert(isGuestOrderTerminalStatus("done") === true, "done still terminal for 24h retention");
assert(isGuestOrderTerminalStatus("cancelled") === true, "cancelled terminal retention");
assert(isGuestOrderTerminalStatus("issued") === false, "issued cleared immediately elsewhere");
assert(isGuestOrderTerminalStatus("accepted") === false, "accepted not terminal");

console.log("guest-order-multi-tracker.check: OK");
