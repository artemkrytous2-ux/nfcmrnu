/**
 * Server-authoritative catalog of homepage purchase CTAs.
 * Client may only send offerCode; title/amount/source are taken from here at submit time.
 */

export const HOME_PURCHASE_OFFER_CODES = [
  "month_990",
  "months6_4490",
  "site_setup_1490",
  "nfc_sticker_690",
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
    title: "Полное оформление под ключ",
    amountRub: 1490,
    sourceLabel: "Дополнительные услуги · Полное оформление под ключ · Заказать",
  },
  nfc_sticker_690: {
    code: "nfc_sticker_690",
    title: "NFC-стикер для отзывов",
    amountRub: 690,
    sourceLabel: "Дополнительные услуги · NFC-стикер для отзывов · Заказать",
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
  if (offer.code === "nfc_sticker_690") {
    return `Здравствуйте! Хочу заказать NFC-стикер для отзывов на Яндекс Картах за ${price} (доставка бесплатная). Подскажите, как оформить заказ?`;
  }
  return `Здравствуйте! Хочу заказать полное оформление под ключ за ${price} (разовая оплата). Подскажите, как оформить заказ?`;
}

/** Opens personal Telegram with a prepared (not auto-sent) message. */
export function homePurchaseTelegramHref(offer: HomePurchaseOffer): string {
  return `https://t.me/${HOME_PURCHASE_TELEGRAM_USER}?text=${encodeURIComponent(
    homePurchaseTelegramMessage(offer),
  )}`;
}
