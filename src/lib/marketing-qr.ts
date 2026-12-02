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
const YANDEX_MAPS_HOST =
  /^(maps\.)?yandex\.(ru|com|by|kz|ua|uz|com\.tr)$/i;
const YA_MAPS_HOST = /^ya\.ru$/i;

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

  if (TWO_GIS_HOST.test(host) || host === "go.2gis.com" || host === "link.2gis.ru") {
    return {
      ok: true,
      platform: "2gis",
      url: parsed.toString(),
      label: "2ГИС",
      cta: "Оставьте отзыв о нас в 2ГИС",
    };
  }

  const yandexMaps =
    (YANDEX_MAPS_HOST.test(host) && (path.includes("/maps") || path.includes("/profile") || path.includes("/org"))) ||
    (host.startsWith("maps.yandex.") && path.length >= 1) ||
    (YA_MAPS_HOST.test(host) && path.includes("/maps"));

  if (yandexMaps || (host === "yandex.ru" && path.startsWith("/maps"))) {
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
