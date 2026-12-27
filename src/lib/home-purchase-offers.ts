/**
 * Server-authoritative catalog of homepage purchase CTAs.
 * Client may only send offerCode; title/amount/source are taken from here at submit time.
 */

export const HOME_PURCHASE_OFFER_CODES = [
  "month_990",
  "months6_4490",
  "site_setup_1790",
  /** @deprecated legacy code — still accepted, resolves to site_setup_1790 */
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

const SITE_SETUP_OFFER: HomePurchaseOffer = {
  code: "site_setup_1790",
  title: "Настройка под ключ",
  amountRub: 1790,
  sourceLabel: "Настройка под ключ · Заказать · 1 790 ₽",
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
  site_setup_1790: SITE_SETUP_OFFER,
  /** Legacy alias — same offer as site_setup_1790 (price/title from current catalog). */
  site_setup_1490: { ...SITE_SETUP_OFFER, code: "site_setup_1490" },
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
  if (code === "site_setup_1490") return SITE_SETUP_OFFER;
  return HOME_PURCHASE_OFFERS[code];
}

export function isSiteSetupOfferCode(code: HomePurchaseOfferCode): boolean {
  return code === "site_setup_1790" || code === "site_setup_1490";
}

/** Full service bullets — shown in the order modal, not on the hero. */
export const SITE_SETUP_OFFER_DETAILS = [
  "Настройка приложения заведения",
  "Заполнение меню — до 20 блюд",
  "Оформление под заведение",
  "30 дней подписки NFCMENU в подарок",
] as const;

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
  return `Здравствуйте! Хочу заказать настройку под ключ за ${price}: приложение, меню до 20 блюд, оформление и 30 дней подписки NFCMENU в подарок. Подскажите, как оформить заказ?`;
}

/** Opens personal Telegram with a prepared (not auto-sent) message. */
export function homePurchaseTelegramHref(offer: HomePurchaseOffer): string {
  return `https://t.me/${HOME_PURCHASE_TELEGRAM_USER}?text=${encodeURIComponent(
    homePurchaseTelegramMessage(offer),
  )}`;
}
