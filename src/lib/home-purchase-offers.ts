/**
 * Server-authoritative catalog of homepage purchase CTAs.
 * Client may only send offerCode; title/amount/source are taken from here at submit time.
 */

export const HOME_PURCHASE_OFFER_CODES = [
  "month_990",
  "months6_4490",
  "site_setup_1490",
] as const;

export type HomePurchaseOfferCode = (typeof HOME_PURCHASE_OFFER_CODES)[number];

export type HomePurchaseOffer = {
  code: HomePurchaseOfferCode;
  /** Display name of tariff / service (stored on the lead). */
  title: string;
  amountRub: number;
  /** Button / card source label for superadmin. */
  sourceLabel: string;
};

export const HOME_PURCHASE_OFFERS: Record<HomePurchaseOfferCode, HomePurchaseOffer> = {
  month_990: {
    code: "month_990",
    title: "Ежемесячный",
    amountRub: 990,
    sourceLabel: "Тарифы · Ежемесячный · Подключить",
  },
  months6_4490: {
    code: "months6_4490",
    title: "На 6 месяцев",
    amountRub: 4490,
    sourceLabel: "Тарифы · На 6 месяцев · Подключить",
  },
  site_setup_1490: {
    code: "site_setup_1490",
    title: "Настройка сайта под ключ",
    amountRub: 1490,
    sourceLabel: "Дополнительные услуги · Настройка сайта под ключ · Заказать настройку",
  },
};

export function isHomePurchaseOfferCode(value: unknown): value is HomePurchaseOfferCode {
  return (
    typeof value === "string" &&
    (HOME_PURCHASE_OFFER_CODES as readonly string[]).includes(value)
  );
}

export function resolveHomePurchaseOffer(code: HomePurchaseOfferCode): HomePurchaseOffer {
  return HOME_PURCHASE_OFFERS[code];
}

export const HOME_PURCHASE_TELEGRAM_USER = "artuomk";
export const HOME_PURCHASE_TELEGRAM_BUTTON_LABEL = "Связаться со мной в Telegram";

/** Pre-filled chat draft for @artuomk — amount comes from the offer catalog. */
export function homePurchaseTelegramMessage(offer: HomePurchaseOffer): string {
  const price = `${offer.amountRub.toLocaleString("ru-RU")} ₽`;
  if (offer.code === "month_990") {
    return `Здравствуйте! Хочу подключить NFCMENU на 1 месяц за ${price}. Подскажите, как оформить подключение?`;
  }
  if (offer.code === "months6_4490") {
    return `Здравствуйте! Хочу подключить NFCMENU на 6 месяцев за ${price}. Подскажите, как оформить подключение?`;
  }
  return `Здравствуйте! Хочу заказать настройку сайта под ключ за ${price} (разовая оплата, отдельно от подписки, перенос до 20 блюд). Подскажите, как оформить заказ?`;
}

/** Opens personal Telegram with a prepared (not auto-sent) message. */
export function homePurchaseTelegramHref(offer: HomePurchaseOffer): string {
  return `https://t.me/${HOME_PURCHASE_TELEGRAM_USER}?text=${encodeURIComponent(
    homePurchaseTelegramMessage(offer),
  )}`;
}
