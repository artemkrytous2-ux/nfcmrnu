export type ReviewPlatform = "2gis" | "yandex";

export type ReviewLinkOk = {
  ok: true;
  platform: ReviewPlatform;
  url: string;
  label: string;
  cta: string;
};

export type ReviewLinkResult =
  | ReviewLinkOk
  | { ok: false; message: string };

export type MarketingQrAssets = {
  url: string;
  png: string;
  svg: string;
};

const TWO_GIS_HOST =
  /(^|\.)2gis\.(ru|com|kz|ua|kg|uz|az|ge|by)$/i;
const TWO_GIS_SHORT_HOST =
  /^(go\.2gis\.com|link\.2gis\.ru|redirect\.2gis\.com|clck\.2gis\.ru)$/i;
const YANDEX_MAPS_HOST =
  /^(maps\.)?yandex\.(ru|com|by|kz|ua|uz|com\.tr)$/i;
const YA_MAPS_HOST = /^ya\.ru$/i;
const YANDEX_MAPS_SHORT_HOST =
  /^(l\.maps\.yandex\.(ru|com)|maps\.yandex\.(ru|com))$/i;

function isTwoGisHost(host: string): boolean {
  return TWO_GIS_HOST.test(host) || TWO_GIS_SHORT_HOST.test(host);
}

function isYandexMapsUrl(host: string, path: string): boolean {
  if (YANDEX_MAPS_SHORT_HOST.test(host)) return true;
  if (host.startsWith("maps.yandex.")) return path.length >= 1;
  if (YA_MAPS_HOST.test(host) && path.includes("/maps")) return true;
  if (host === "yandex.ru" && path.startsWith("/maps")) return true;
  if (
    YANDEX_MAPS_HOST.test(host) &&
    (path.includes("/maps") || path.includes("/profile") || path.includes("/org") || path.includes("/-/"))
  ) {
    return true;
  }
  return false;
}

export function parseReviewPlatformUrl(raw: string): ReviewLinkResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: "Вставьте ссылку на отзывы в 2ГИС или Яндекс Картах." };
  }

  let parsed: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withProtocol);
  } catch {
    return { ok: false, message: "Ссылка некорректна. Проверьте адрес и попробуйте снова." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: "Допустимы только ссылки http:// или https://." };
  }

  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const path = parsed.pathname.toLowerCase();

  // Detect by hostname (and maps path for Yandex) — never by venue name or free text.
  if (isTwoGisHost(host)) {
    return {
      ok: true,
      platform: "2gis",
      url: parsed.toString(),
      label: "2ГИС",
      cta: "Оставьте отзыв о нас в 2ГИС",
    };
  }

  if (isYandexMapsUrl(host, path)) {
    return {
      ok: true,
      platform: "yandex",
      url: parsed.toString(),
      label: "Яндекс Карты",
      cta: "Поделитесь впечатлениями на Яндекс Картах",
    };
  }

  return {
    ok: false,
    message: "Поддерживаются только ссылки 2ГИС и Яндекс Карт. Другие сайты не принимаются.",
  };
}

/**
 * Printable review cards: accepts both Yandex Maps and 2GIS organization / short links.
 * Preserves the exact input URL (normalized only by the URL parser).
 */
export function parsePrintableReviewMapsUrl(raw: string): ReviewLinkResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: "Вставьте ссылку на заведение в Яндекс Картах или 2ГИС.",
    };
  }
  return parseReviewPlatformUrl(trimmed);
}

/** Strict Yandex Maps link (rejects 2GIS). Kept for callers that need Yandex-only. */
export function parseYandexMapsReviewUrl(raw: string): ReviewLinkResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: "Вставьте ссылку на карточку заведения в Яндекс Картах." };
  }
  const parsed = parseReviewPlatformUrl(trimmed);
  if (!parsed.ok) {
    if (/2gis/i.test(trimmed)) {
      return { ok: false, message: "Для этих карточек нужна ссылка Яндекс Карт, не 2ГИС." };
    }
    return parsed;
  }
  if (parsed.platform !== "yandex") {
    return { ok: false, message: "Для этих карточек нужна ссылка Яндекс Карт, не 2ГИС." };
  }
  return parsed;
}

export type ReviewPlatformStyle = {
  background: string;
  foreground: string;
  muted: string;
  accent: string;
  accentSoft: string;
  emblemSrc: string;
  emblemAlt: string;
  emblemWidth: number;
  emblemHeight: number;
};

/** Эмблемы взяты с официальных сайтов сервисов (см. public/brand). */
export function reviewPlatformStyle(platform: ReviewPlatform): ReviewPlatformStyle {
  if (platform === "2gis") {
    return {
      background: "#FFFFFF",
      foreground: "#1A1A1A",
      muted: "#5C5C5C",
      accent: "#19AA1E",
      accentSoft: "rgba(25, 170, 30, 0.12)",
      emblemSrc: "/brand/2gis-logo.svg",
      emblemAlt: "2ГИС",
      emblemWidth: 120,
      emblemHeight: 120,
    };
  }
  return {
    background: "#FFFFFF",
    foreground: "#1A1A1A",
    muted: "#5C5C5C",
    accent: "#FFCC00",
    accentSoft: "rgba(255, 204, 0, 0.22)",
    emblemSrc: "/brand/yandex-maps-emblem.svg",
    emblemAlt: "Яндекс Карты",
    emblemWidth: 112,
    emblemHeight: 112,
  };
}
