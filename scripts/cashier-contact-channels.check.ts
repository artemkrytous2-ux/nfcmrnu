/**
 * Local checks: independent cashier contact channels (Telegram / MAX).
 * Run: npx --yes tsx scripts/cashier-contact-channels.check.ts
 */
import {
  cashierContactButtonLabel,
  cashierContactHref,
  resolveOwnerCashierContactChannels,
  resolveOwnerClientContactChannels,
} from "../src/lib/order";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

const both = resolveOwnerCashierContactChannels({ telegram: true, max: true }, true);
assert(both.length === 2 && both[0] === "telegram" && both[1] === "max", "both channels");

const onlyTg = resolveOwnerCashierContactChannels({ telegram: true, max: false }, true);
assert(onlyTg.length === 1 && onlyTg[0] === "telegram", "telegram only");

const onlyMax = resolveOwnerCashierContactChannels({ telegram: false, max: true }, true);
assert(onlyMax.length === 1 && onlyMax[0] === "max", "max only");

const none = resolveOwnerCashierContactChannels({ telegram: false, max: false }, true);
assert(none.length === 0, "none");

const ordersOff = resolveOwnerCashierContactChannels({ telegram: true, max: true }, false);
assert(ordersOff.length === 0, "order_enabled false hides contact");

const flags = resolveOwnerClientContactChannels({ telegram: false, max: true }, true);
assert(flags.telegram === false && flags.max === true, "independent flags");

assert(
  cashierContactButtonLabel("telegram") === "Связаться с кассиром через Telegram",
  "telegram label",
);
assert(cashierContactButtonLabel("max") === "Связаться с кассиром через MAX", "max label");

const tgHref = cashierContactHref("telegram", "+7 900 000-00-00", "Здравствуйте!");
assert(typeof tgHref === "string" && tgHref.includes("t.me/"), "telegram href");

const maxHref = cashierContactHref("max", "+7 900 000-00-00", "Здравствуйте!");
assert(typeof maxHref === "string" && maxHref.includes("max.ru"), "max share href");

console.log("cashier-contact-channels.check: OK");
