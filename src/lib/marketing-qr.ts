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

/** Strip wrapping quotes / trailing punctuation often left after paste from messengers. */
function cleanExtractedUrlToken(token: string): string {
  let value = token.trim();
  value = value.replace(/^[\s([{«"“'‘<]+/u, "");
  value = value.replace(/[\s)\]}»"'”’>.,;:!?…]+$/u, "");
  return value.trim();
}

/**
 * Pull candidate http(s) URLs and bare maps hosts from free-form pasted text.
 * Does not invent links — only returns substrings found in the input.
 */
export function extractUrlCandidatesFromText(raw: string): string[] {
  const text = raw.replace(/\u00a0/g, " ").trim();
  if (!text) return [];

  const found: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    const cleaned = cleanExtractedUrlToken(token);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(cleaned);
  };

  const withProtocol = text.match(/https?:\/\/[^\s<>"'«»]+/gi) ?? [];
  for (const match of withProtocol) push(match);

  const bare =
    text.match(
      /(?:^|[\s([{«"'“‘])((?:(?:maps|l\.maps)\.)?yandex\.(?:ru|com|by|kz|ua|uz|com\.tr)|ya\.ru|(?:go\.|link\.|redirect\.|clck\.)?2gis\.(?:ru|com|kz|ua|kg|uz|az|ge|by))[^\s<>"'«»]*/gi,
    ) ?? [];
  for (const match of bare) {
    const cleaned = cleanExtractedUrlToken(match.replace(/^[\s([{«"'“‘]+/u, ""));
    if (!/^https?:\/\//i.test(cleaned)) push(`https://${cleaned}`);
    else push(cleaned);
  }

  return found;
}

function classifyMapsUrl(rawUrl: string): ReviewLinkResult {
  const trimmed = rawUrl.trim();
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
  // Keep path/query/hash from the pasted org link — never rewrite to a service homepage.
  const url = parsed.toString();

  if (isTwoGisHost(host)) {
    return {
      ok: true,
      platform: "2gis",
      url,
      label: "2ГИС",
      cta: "Оставьте отзыв о нас в 2ГИС",
    };
  }

  if (isYandexMapsUrl(host, path)) {
    return {
      ok: true,
      platform: "yandex",
      url,
      label: "Яндекс Карты",
      cta: "Поделитесь впечатлениями на Яндекс Картах",
    };
  }

  return {
    ok: false,
    message:
      "Неизвестный адрес. Нужна ссылка на заведение в Яндекс Картах или 2ГИС (yandex.ru/maps, 2gis.ru и т.п.).",
  };
}

export function parseReviewPlatformUrl(raw: string): ReviewLinkResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: "Вставьте ссылку на отзывы в 2ГИС или Яндекс Картах." };
  }
  return classifyMapsUrl(trimmed);
}

/**
 * Printable review cards / flyers: accepts a clean URL or free-form text containing
 * a Yandex Maps or 2GIS organization / short link. Preserves the extracted URL
 * (normalized only by the URL parser — not replaced with a homepage).
 */
export function parsePrintableReviewMapsUrl(raw: string): ReviewLinkResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: "Вставьте ссылку на заведение в Яндекс Картах или 2ГИС.",
    };
  }

  const candidates = extractUrlCandidatesFromText(trimmed);
  if (candidates.length === 0) {
    // Whole field might still be a bare URL without a detectable host pattern.
    const direct = classifyMapsUrl(trimmed);
    if (direct.ok) return direct;
    return {
      ok: false,
      message:
        "Не нашли ссылку на Яндекс Карты или 2ГИС. Вставьте URL или текст, где есть такая ссылка.",
    };
  }

  const classified: ReviewLinkOk[] = [];
  let lastUnknown: ReviewLinkResult | null = null;
  for (const candidate of candidates) {
    const result = classifyMapsUrl(candidate);
    if (result.ok) classified.push(result);
    else lastUnknown = result;
  }

  if (classified.length === 0) {
    return (
      lastUnknown ?? {
        ok: false,
        message:
          "Неизвестный адрес. Нужна ссылка на заведение в Яндекс Картах или 2ГИС (yandex.ru/maps, 2gis.ru и т.п.).",
      }
    );
  }

  const platforms = new Set(classified.map((item) => item.platform));
  if (platforms.size > 1) {
    return {
      ok: false,
      message: "Найдены ссылки и на Яндекс Карты, и на 2ГИС. Вставьте только одну ссылку.",
    };
  }

  // Same platform twice → first extracted org link (stable, not random).
  return classified[0]!;
}

/** Fixed CTA inside the review flyer sage pill (platform name is separate). */
export function reviewFlyerCta(): string {
  return "Отсканируйте QR-код и оставьте отзыв";
}

/** Platform line under the flyer pill — from the pasted maps link. */
export function reviewFlyerPlatformLabel(platform: ReviewPlatform): string {
  return platform === "2gis" ? "2ГИС" : "Яндекс Карты";
}

