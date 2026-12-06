import { formatPrice, type OrderChannels, type Venue } from "@/lib/menu";

export type CartLine = {
  id: string;
  name: string;
  price: number;
  quantity: number;
  /** Guest-facing dish copy; optional for server-replay lines. */
  description?: string;
  /** Dish image path/URL for cart and confirm rows; optional for server-replay lines. */
  image?: string;
};

export type Pickup = "now" | "soon" | "time";

/** Клиентский мессенджер для связи гостя с кассиром. */
export type OrderChannel = "telegram" | "max";

/**
 * Значение orders.channel после миграции 66.
 * none = клиентские мессенджеры выключены; не влияет на Telegram outbox владельцу.
 */
export type OrderDbChannel = OrderChannel | "none";

export type OrderDraft = {
  venueName: string;
  lines: CartLine[];
  total: number;
  pickup: Pickup;
  pickupTime: string;
  name: string;
  phone: string;
  comment: string;
  /** Клиентский мессенджер; none/undefined — строку про кассира в мессенджере не добавляем. */
  channel?: OrderChannel | "none" | "";
  destinationPhone: string;
  orderCode?: string;
  paymentMethodLabel?: string;
};

export const CART_STORAGE_KEY = "nfcmenu.cart.v1";

const pickupLabel: Record<Pickup, string> = {
  now: "Сейчас",
  soon: "Через 30 мин",
  time: "Ко времени",
};

export const channelLabel: Record<OrderChannel, string> = {
  telegram: "Telegram",
  max: "MAX",
};

export function lineTotal(line: CartLine) {
  return line.price * line.quantity;
}

export function cartCount(lines: CartLine[]) {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function cartTotal(lines: CartLine[]) {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0);
}

export function formatPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  if (!digits) return "";
  let normalized = digits;
  if (normalized.startsWith("8")) normalized = `7${normalized.slice(1)}`;
  if (!normalized.startsWith("7")) normalized = `7${normalized}`;
  normalized = normalized.slice(0, 11);
  const rest = normalized.slice(1);
  let result = "+7";
  if (rest.length > 0) result += ` ${rest.slice(0, 3)}`;
  if (rest.length > 3) result += ` ${rest.slice(3, 6)}`;
  if (rest.length > 6) result += `-${rest.slice(6, 8)}`;
  if (rest.length > 8) result += `-${rest.slice(8, 10)}`;
  return result;
}

export function phoneDigits(value: string) {
  return value.replace(/\D/g, "");
}

/** Ссылка tel: по номеру. Пустая строка, если цифр нет. */
export function venuePhoneHref(phone: string) {
  const value = phone.trim();
  const href = value.replace(/[^\d+]/g, "");
  return /\d/.test(href) ? `tel:${href}` : "";
}

export function availableChannels(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OrderChannel[] {
  if (!orderEnabled) return [];
  const list: OrderChannel[] = [];
  if (channels.telegram) list.push("telegram");
  if (channels.max) list.push("max");
  return list;
}

export function buildOrderMessage(order: OrderDraft) {
  const when = order.pickup === "time" ? `Ко времени ${order.pickupTime}` : pickupLabel[order.pickup];
  const items = order.lines
    .map(
      (line) =>
        `${line.name} — ${line.quantity} × ${formatPrice(line.price)} = ${formatPrice(lineTotal(line))}`,
    )
    .join("\n");
  const comment = order.comment.trim() ? order.comment.trim() : "нет";

  const header = order.orderCode
    ? [order.venueName, `Новый заказ · № ${order.orderCode}`]
    : [order.venueName, "Новый заказ"];

  return [
    ...header,
    "",
    items,
    "",
    `Итого: ${formatPrice(order.total)}`,
    `Когда: ${when}`,
    ...(order.paymentMethodLabel ? [`Оплата: ${order.paymentMethodLabel}`] : []),
    "",
    `Имя: ${order.name.trim()}`,
    `Телефон: ${order.phone.trim()}`,
    `Комментарий: ${comment}`,
    ...(order.channel === "telegram" || order.channel === "max"
      ? [`Кассир: ${order.destinationPhone}, ${channelLabel[order.channel]}`]
      : order.destinationPhone.trim()
        ? [`Телефон кассира: ${order.destinationPhone}`]
        : []),
  ].join("\n");
}

export function newGuestOrderIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const rand = (Math.random() * 16) | 0;
    const value = char === "x" ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function messengerLink(channel: OrderChannel, phone: string, message: string) {
  const text = encodeURIComponent(message);
  const digits = phone.replace(/\D/g, "");
  if (channel === "telegram") {
    return `https://t.me/+${digits}?text=${text}`;
  }
  return `https://max.ru/:share?text=${text}`;
}

/**
 * Клиентская связь с кассиром (telegram_enabled / max_enabled).
 * Только кнопки «написать в Telegram/MAX» у гостя — НЕ каналы уведомлений владельцу.
 * Флаги независимы: можно включить один, оба или ни одного.
 */
export type OwnerClientContactChannels = {
  telegram: boolean;
  max: boolean;
};

export function resolveOwnerClientContactChannels(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OwnerClientContactChannels {
  // order_enabled=false — приём заказов выключен; кнопок связи после заказа тоже нет.
  if (orderEnabled === false) {
    return { telegram: false, max: false };
  }
  return {
    telegram: channels.telegram === true,
    max: channels.max === true,
  };
}

export function ownerClientContactChannelsList(
  contact: OwnerClientContactChannels,
): OrderChannel[] {
  const list: OrderChannel[] = [];
  if (contact.telegram) list.push("telegram");
  if (contact.max) list.push("max");
  return list;
}

/** Все включённые каналы связи гостя с кассиром (порядок: Telegram, затем MAX). */
export function resolveOwnerCashierContactChannels(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OrderChannel[] {
  return ownerClientContactChannelsList(
    resolveOwnerClientContactChannels(channels, orderEnabled),
  );
}

/**
 * @deprecated Для одной кнопки; предпочтите resolveOwnerCashierContactChannels.
 * Если включены оба — возвращает Telegram (исторический приоритет).
 */
export function resolveOwnerCashierContactChannel(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OrderChannel | null {
  return resolveOwnerCashierContactChannels(channels, orderEnabled)[0] ?? null;
}

export function cashierContactButtonLabel(channel: OrderChannel) {
  if (channel === "telegram") return "Связаться с кассиром через Telegram";
  return "Связаться с кассиром через MAX";
}

/**
 * Значение для колонки orders.channel (после 66: telegram|max|none).
 * Отражает только клиентскую связь, не outbox-уведомления владельцу.
 */
export function primaryOrderChannelForDb(
  contact: OwnerClientContactChannels,
): OrderDbChannel {
  if (contact.telegram) return "telegram";
  if (contact.max) return "max";
  return "none";
}

/** @deprecated */
export type OwnerNotificationChannels = OwnerClientContactChannels;

/** @deprecated используйте resolveOwnerClientContactChannels */
export function resolveOwnerNotificationChannels(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OwnerClientContactChannels {
  return resolveOwnerClientContactChannels(channels, orderEnabled);
}

/** @deprecated */
export function ownerNotificationChannelsList(
  contact: OwnerClientContactChannels,
): OrderChannel[] {
  return ownerClientContactChannelsList(contact);
}

/** @deprecated */
export function resolveOwnerOrderChannel(
  channels: OrderChannels,
  orderEnabled: boolean = true,
): OrderDbChannel {
  return primaryOrderChannelForDb(resolveOwnerClientContactChannels(channels, orderEnabled));
}

/**
 * Рабочая ссылка на кассира через существующие messenger URL.
 * Без фиктивных контактов: Telegram требует корректный телефон заведения.
 */
export function cashierContactHref(
  channel: OrderChannel,
  orderPhone: string,
  message: string,
): string | null {
  const digits = phoneDigits(orderPhone);
  if (channel === "telegram") {
    if (digits.length < 11) return null;
    return messengerLink("telegram", orderPhone, message);
  }
  // MAX: используем только уже существующий share-URL из messengerLink.
  const text = message.trim() || "Здравствуйте!";
  return messengerLink("max", orderPhone, text);
}

export function venueContacts(venue: Venue) {
  return [venue.address, venue.phone].filter(Boolean).join(" · ");
}
