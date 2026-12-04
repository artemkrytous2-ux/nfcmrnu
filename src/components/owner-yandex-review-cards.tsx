"use client";

import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  parsePrintableReviewMapsUrl,
  type MarketingQrAssets,
  type ReviewLinkOk,
  type ReviewPlatform,
} from "@/lib/marketing-qr";

const TWO_GIS_GREEN = "#19AA1E";
import { venueMarketingFileStem } from "@/lib/venue-public-url";
import { panelBtnGhostClass, panelBtnPrimaryClass, panelFieldClass, panelTextareaClass } from "@/components/admin-ui";

/** YS Display Bold — same family as the official Yandex wordmark on the reference card. */
import "@/components/ys-display.css";

/** Design canvas: 10 CSS px = 1 mm → exact A4 210×297 mm. */
const MM = 10;
const PAGE_W = 210 * MM;
const PAGE_H = 297 * MM;
const CARD_W = 105 * MM;
const CARD_H = 148.5 * MM;
/** «ЯНДЕКС КАРТЫ» wordmark (~10 mm letter height in YS Display Black). */
const WORDMARK_MM = 10;
const WORDMARK_PX = WORDMARK_MM * MM;
const WORDMARK_WEIGHT = 900;
/** Rating stars ~11 mm each. */
const STAR_MM = 11;
const STAR_PX = STAR_MM * MM;
/** Extra white padding around the QR box (mm) — scan quiet zone outside modules. */
const QR_QUIET_MM = 3;
const QR_QUIET_PX = QR_QUIET_MM * MM;
/**
 * QR module size: exactly 1.5× the previous clamp (47.6–56 mm → 71.4–84 mm).
 * Prefer the free band fully (scale 1) so the larger QR can actually land.
 */
const QR_SLOT_SCALE = 1;
const QR_MIN_MM = 71.4;
const QR_MIN_PX = QR_MIN_MM * MM;
const QR_MAX_MM = 84;
const QR_MAX_PX = QR_MAX_MM * MM;
/** High-res PNG fallback; SVG is preferred for crisp scaling. */
const QR_SOURCE_PX = 1024;
/** Modules of quiet zone baked into the QR asset itself. */
const QR_MARGIN_MODULES = 4;
/** NFCMENU footer (~2 mm → ~40% larger than previous 14px). */
const FOOTER_MM = 2;
const FOOTER_PX = FOOTER_MM * MM;
const DEFAULT_CARD_TEXT = "Будем рады вашему отзыву!";
const MAX_VENUE_LEN = 80;
const MAX_TEXT_LEN = 160;
const YS_DISPLAY = '"YS Display", sans-serif';

async function ensureYandexWordmarkFont() {
  if (typeof document === "undefined" || !document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load(`${WORDMARK_WEIGHT} ${WORDMARK_PX}px "YS Display"`),
      document.fonts.load(`800 ${WORDMARK_PX}px "YS Display"`),
      document.fonts.load(`700 ${WORDMARK_PX}px "YS Display"`),
    ]);
    await document.fonts.ready;
  } catch {
    /* preview still renders once @font-face loads */
  }
}

async function fontFileToBase64(path: string): Promise<string | null> {
  try {
    const response = await fetch(path);
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  } catch {
    return null;
  }
}

/** Embed YS Display weights as data-URLs so html-to-image keeps Yandex letterforms in PDF. */
async function yandexWordmarkFontEmbedCSS(): Promise<string> {
  const faces: Array<{ file: string; weight: number }> = [
    { file: "/fonts/ys/display-black.woff2", weight: 900 },
    { file: "/fonts/ys/display-heavy.woff2", weight: 800 },
    { file: "/fonts/ys/display-bold.woff2", weight: 700 },
  ];
  const parts: string[] = [];
  for (const face of faces) {
    const base64 = await fontFileToBase64(face.file);
    if (!base64) continue;
    parts.push(
      `@font-face{font-family:'YS Display';src:url(data:font/woff2;base64,${base64}) format('woff2');font-weight:${face.weight};font-style:normal;font-display:block;}`,
    );
  }
  return parts.join("");
}

type Notice = { tone: "error" | "success"; text: string };

type Props = {
  venueName: string;
  slug: string;
};

function downloadDataUrl(dataUrl: string, fileName: string) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function venueTitleFontSize(name: string) {
  const len = name.trim().length;
  if (len <= 14) return 54;
  if (len <= 22) return 46;
  if (len <= 32) return 38;
  if (len <= 48) return 32;
  return 28;
}

function promoTextFontSize(text: string) {
  const len = text.trim().length;
  if (len <= 40) return 26;
  if (len <= 80) return 23;
  if (len <= 120) return 21;
  return 19;
}

function PreviewFrame({
  width,
  height,
  maxPreview = 300,
  children,
}: {
  width: number;
  height: number;
  maxPreview?: number;
  children: ReactNode;
}) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [previewW, setPreviewW] = useState(() => Math.min(maxPreview, width));

  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;

    const update = () => {
      const available = shell.clientWidth;
      const next = Math.min(maxPreview, width, Math.max(0, available));
      setPreviewW(next);
    };

    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [maxPreview, width]);

  const scale = previewW > 0 ? previewW / width : 0;
  return (
    <div ref={shellRef} className="w-full min-w-0 max-w-full">
      <div
        className="mx-auto origin-top"
        style={{
          width: previewW,
          height: previewW * (height / width),
        }}
      >
        <div
          style={{
            width,
            height,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function OwnerYandexReviewCards({ venueName, slug }: Props) {
  const [rawUrl, setRawUrl] = useState("");
  const [editedVenueName, setEditedVenueName] = useState<string | null>(null);
  const [cardText, setCardText] = useState(DEFAULT_CARD_TEXT);
  const [qr, setQr] = useState<MarketingQrAssets | null>(null);
  const [busy, setBusy] = useState<"pdf" | "png" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const cardVenueName = editedVenueName ?? venueName;

  const parsed = useMemo(() => parsePrintableReviewMapsUrl(rawUrl), [rawUrl]);
  const link: ReviewLinkOk | null = parsed.ok ? parsed : null;
  const platform: ReviewPlatform | null = link?.platform ?? null;
  const fileStem = useMemo(() => venueMarketingFileStem(slug, cardVenueName || venueName), [
    slug,
    cardVenueName,
    venueName,
  ]);
  const qrDataUrl = useMemo(() => {
    if (!link || !qr || qr.url !== link.url) return "";
    if (qr.svg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.svg)}`;
    }
    return qr.png;
  }, [link, qr]);
  const canExport = Boolean(link && qrDataUrl);
  const platformFileTag = platform === "2gis" ? "2gis" : "yandex";

  useEffect(() => {
    if (!link) return;
    let cancelled = false;
    void (async () => {
      try {
        const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
        const assets = await generateMarketingQr(link.url, {
          width: QR_SOURCE_PX,
          margin: QR_MARGIN_MODULES,
          dark: "#000000",
          light: "#FFFFFF",
        });
        if (cancelled) return;
        setQr(assets);
        setNotice(null);
      } catch {
        if (cancelled) return;
        setQr(null);
        setNotice({ tone: "error", text: "Не удалось сгенерировать QR-код." });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [link]);

  const exportPdf = async () => {
    if (!sheetRef.current || !canExport || !platform) {
      setNotice({ tone: "error", text: "Вставьте корректную ссылку Яндекс Карт или 2ГИС." });
      return;
    }
    setBusy("pdf");
    setNotice(null);
    try {
      if (platform === "yandex") await ensureYandexWordmarkFont();
      const fontEmbedCSS = platform === "yandex" ? await yandexWordmarkFontEmbedCSS() : "";
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(sheetRef.current, {
        cacheBust: true,
        pixelRatio: 2,
        width: PAGE_W,
        height: PAGE_H,
        fontEmbedCSS: fontEmbedCSS || undefined,
        style: {
          transform: "none",
          width: `${PAGE_W}px`,
          height: `${PAGE_H}px`,
        },
      });
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "mm",
        format: "a4",
        compress: true,
      });
      pdf.addImage(dataUrl, "PNG", 0, 0, 210, 297, undefined, "FAST");
      pdf.save(`${fileStem}-${platformFileTag}-review-cards-a4.pdf`);
      setNotice({
        tone: "success",
        text: `PDF A4 (4 карточки · ${platform === "2gis" ? "2ГИС" : "Яндекс Карты"}) скачан.`,
      });
    } catch {
      setNotice({ tone: "error", text: "Не удалось сохранить PDF. Попробуйте снова." });
    } finally {
      setBusy(null);
    }
  };

  const exportPngPreview = async () => {
    if (!sheetRef.current || !canExport || !platform) {
      setNotice({ tone: "error", text: "Вставьте корректную ссылку Яндекс Карт или 2ГИС." });
      return;
    }
    setBusy("png");
    setNotice(null);
    try {
      if (platform === "yandex") await ensureYandexWordmarkFont();
      const fontEmbedCSS = platform === "yandex" ? await yandexWordmarkFontEmbedCSS() : "";
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(sheetRef.current, {
        cacheBust: true,
        pixelRatio: 2,
        width: PAGE_W,
        height: PAGE_H,
        fontEmbedCSS: fontEmbedCSS || undefined,
        style: {
          transform: "none",
          width: `${PAGE_W}px`,
          height: `${PAGE_H}px`,
        },
      });
      downloadDataUrl(dataUrl, `${fileStem}-${platformFileTag}-review-cards-a4.png`);
      setNotice({ tone: "success", text: "PNG-превью листа скачано." });
    } catch {
      setNotice({ tone: "error", text: "Не удалось сохранить PNG." });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void ensureYandexWordmarkFont();
  }, []);

  return (
    <div className="grid min-w-0 gap-5 border-t border-line pt-6">
      <div className="min-w-0">
        <p className="panel-eyebrow text-accent">Карточки для отзывов · Яндекс Карты и 2ГИС</p>
        <p className="mt-2 text-sm leading-6 text-muted">
          Вставьте ссылку на заведение — макет определится автоматически. Лист A4 с четырьмя
          одинаковыми карточками. Название и текст обновляют превью сразу при вводе. Данные хранятся
          только в этом сеансе.
        </p>
      </div>

      <label className="grid min-w-0 gap-2 text-sm">
        <span className="text-muted">Ссылка на Яндекс Карты или 2ГИС</span>
        <input
          value={rawUrl}
          onChange={(event) => {
            setRawUrl(event.target.value);
            setNotice(null);
          }}
          placeholder="https://yandex.ru/maps/... или https://2gis.ru/..."
          className={panelFieldClass}
        />
      </label>

      {rawUrl.trim() ? (
        link ? (
          <div className="grid min-w-0 gap-1 text-sm text-muted" role="status">
            <p>
              Макет:{" "}
              <span className="font-semibold text-ink">
                {platform === "2gis" ? "2ГИС" : "Яндекс Карты"}
              </span>
            </p>
            <p className="break-all">
              QR ведёт на:{" "}
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-accent underline">
                {link.url}
              </a>
            </p>
          </div>
        ) : (
          <p className="text-sm panel-danger-text" role="alert">
            {parsed.ok ? "" : parsed.message}
          </p>
        )
      ) : null}

      <label className="grid min-w-0 gap-2 text-sm">
        <span className="text-muted">Название заведения</span>
        <input
          value={cardVenueName}
          maxLength={MAX_VENUE_LEN}
          onChange={(event) => setEditedVenueName(event.target.value.slice(0, MAX_VENUE_LEN))}
          className={panelFieldClass}
        />
      </label>

      <label className="grid min-w-0 gap-2 text-sm">
        <span className="text-muted">Текст на карточке</span>
        <textarea
          value={cardText}
          maxLength={MAX_TEXT_LEN}
          rows={3}
          onChange={(event) => setCardText(event.target.value.slice(0, MAX_TEXT_LEN))}
          className={panelTextareaClass}
        />
        <span className="text-xs text-muted">
          {cardText.length}/{MAX_TEXT_LEN}
        </span>
      </label>

      <div className="min-w-0">
        <p className="panel-eyebrow text-accent">
          Предпросмотр A4 · 2×2
          {platform ? ` · ${platform === "2gis" ? "2ГИС" : "Яндекс Карты"}` : ""}
        </p>
        <div className="mt-3 max-w-full overflow-hidden rounded-2xl border border-line bg-background p-3">
          <PreviewFrame width={PAGE_W} height={PAGE_H} maxPreview={300}>
            <ReviewCardsSheet
              ref={sheetRef}
              platform={platform ?? "yandex"}
              venueName={cardVenueName}
              cardText={cardText}
              qrDataUrl={qrDataUrl}
            />
          </PreviewFrame>
        </div>
        <p className="mt-2 text-xs leading-5 text-muted">
          Печать: A4, масштаб 100%. Разрежьте по тонким линиям на 4 карточки ~105×148,5&nbsp;мм.
        </p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          disabled={Boolean(busy) || !canExport}
          onClick={() => void exportPdf()}
          className={`${panelBtnPrimaryClass} w-full sm:w-auto`}
        >
          {busy === "pdf" ? "Готовим PDF…" : "Скачать PDF A4"}
        </button>
        <button
          type="button"
          disabled={Boolean(busy) || !canExport}
          onClick={() => void exportPngPreview()}
          className={`${panelBtnGhostClass} w-full sm:w-auto`}
        >
          {busy === "png" ? "…" : "PNG-превью"}
        </button>
      </div>

      {notice ? (
        <p
          className={`text-sm ${notice.tone === "error" ? "panel-danger-text" : "text-accent"}`}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}

const ReviewCardsSheet = forwardRef<
  HTMLDivElement,
  {
    platform: ReviewPlatform;
    venueName: string;
    cardText: string;
    qrDataUrl: string;
  }
>(function ReviewCardsSheet({ platform, venueName, cardText, qrDataUrl }, ref) {
  const title = venueName.trim() || "Заведение";
  const text = cardText.trim() || DEFAULT_CARD_TEXT;
  const cards = [0, 1, 2, 3];

  return (
    <div
      ref={ref}
      style={{
        position: "relative",
        width: PAGE_W,
        height: PAGE_H,
        background: "#FFFFFF",
        color: "#111111",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `${CARD_W}px ${CARD_W}px`,
          gridTemplateRows: `${CARD_H}px ${CARD_H}px`,
          width: PAGE_W,
          height: PAGE_H,
        }}
      >
        {cards.map((index) => (
          <MapsReviewCard
            key={`${platform}-${index}`}
            platform={platform}
            venueName={title}
            cardText={text}
            qrDataUrl={qrDataUrl}
          />
        ))}
      </div>

      <div
        aria-hidden
        style={{
          position: "absolute",
          left: CARD_W - 0.5,
          top: 0,
          width: 1,
          height: PAGE_H,
          background: "#CFCFCF",
          pointerEvents: "none",
        }}
      />
      <div
        aria-hidden
        style={{
          position: "absolute",
          left: 0,
          top: CARD_H - 0.5,
          width: PAGE_W,
          height: 1,
          background: "#CFCFCF",
          pointerEvents: "none",
        }}
      />
    </div>
  );
});

/**
 * «ЯНДЕКС КАРТЫ» in YS Display Black — same Yandex Sans Display family as the reference
 * Maps card, heavier weight for a firmer logo lockup. Red «Я», black remainder.
 */
function YandexMapsWordmark({ fontSize = WORDMARK_PX }: { fontSize?: number }) {
  return (
    <p
      aria-hidden
      style={{
        margin: 0,
        fontFamily: YS_DISPLAY,
        fontSize,
        lineHeight: 1,
        fontWeight: WORDMARK_WEIGHT,
        letterSpacing: "-0.02em",
        textTransform: "uppercase",
        textAlign: "center",
        flexShrink: 0,
        width: "100%",
        WebkitFontSmoothing: "antialiased",
      }}
    >
      <span style={{ color: "#FC3F1D", marginRight: "0.09em" }}>Я</span>
      <span style={{ color: "#111111" }}>НДЕКС КАРТЫ</span>
    </p>
  );
}

/** «2ГИС» wordmark in brand green — same weight/scale band as the Yandex lockup. */
function TwoGisWordmark({ fontSize = WORDMARK_PX }: { fontSize?: number }) {
  return (
    <p
      aria-hidden
      style={{
        margin: 0,
        fontFamily: YS_DISPLAY,
        fontSize: fontSize * 1.15,
        lineHeight: 1,
        fontWeight: WORDMARK_WEIGHT,
        letterSpacing: "-0.03em",
        textTransform: "uppercase",
        textAlign: "center",
        flexShrink: 0,
        width: "100%",
        color: TWO_GIS_GREEN,
        WebkitFontSmoothing: "antialiased",
      }}
    >
      2ГИС
    </p>
  );
}

function PlatformWordmark({ platform }: { platform: ReviewPlatform }) {
  if (platform === "2gis") return <TwoGisWordmark />;
  return <YandexMapsWordmark />;
}

/** Five bright yellow rating stars under the wordmark — same placement/meaning as on the reference. */
function ReviewRatingStars({ size = STAR_PX, gap = 12 }: { size?: number; gap?: number }) {
  const starPath =
    "M12 1.6l2.7 6.4 6.9.6-5.2 4.6 1.6 6.7L12 16.6 5.95 19.9l1.6-6.7L2.35 8.6l6.9-.6L12 1.6z";
  return (
    <div
      aria-hidden
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap,
        flexShrink: 0,
      }}
    >
      {[0, 1, 2, 3, 4].map((index) => (
        <svg
          key={index}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          style={{ display: "block", flexShrink: 0 }}
        >
          <path d={starPath} fill="#FFCC00" />
        </svg>
      ))}
    </div>
  );
}

/**
 * Shared composition for Yandex Maps and 2GIS:
 * platform wordmark → stars → venue → promo → QR → NFCMENU.
 * QR size is measured from free space between promo text and footer.
 */
function MapsReviewCard({
  platform,
  venueName,
  cardText,
  qrDataUrl,
}: {
  platform: ReviewPlatform;
  venueName: string;
  cardText: string;
  qrDataUrl: string;
}) {
  const titleSize = venueTitleFontSize(venueName);
  const textSize = promoTextFontSize(cardText);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [qrSide, setQrSide] = useState(QR_MIN_PX);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;

    const measure = () => {
      const maxSide = Math.min(slot.clientWidth, slot.clientHeight) - QR_QUIET_PX * 2;
      if (maxSide <= 0) return;
      const fitted = Math.floor(maxSide * QR_SLOT_SCALE);
      const side = Math.min(QR_MAX_PX, Math.max(QR_MIN_PX, fitted), maxSide);
      setQrSide(side);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => observer.disconnect();
  }, [venueName, cardText, platform]);

  return (
    <div
      style={{
        width: CARD_W,
        height: CARD_H,
        boxSizing: "border-box",
        padding: "28px 36px 22px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        background: "#FFFFFF",
        color: "#111111",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          width: "100%",
          flexShrink: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        <PlatformWordmark platform={platform} />
        <div style={{ marginTop: 18 }}>
          <ReviewRatingStars size={STAR_PX} gap={10} />
        </div>

        <h2
          style={{
            margin: "22px 0 0",
            fontSize: titleSize,
            lineHeight: 1.1,
            fontWeight: 800,
            letterSpacing: "-0.03em",
            color: "#111111",
            wordBreak: "break-word",
            width: "100%",
          }}
        >
          {venueName}
        </h2>
        <p
          style={{
            margin: "12px 0 0",
            fontSize: textSize,
            lineHeight: 1.3,
            fontWeight: 500,
            color: "#1A1A1A",
            wordBreak: "break-word",
            width: "100%",
          }}
        >
          {cardText}
        </p>
      </div>

      {/* Free band between promo and NFCMENU — QR at 1.5× prior size, with quiet zone. */}
      <div
        ref={slotRef}
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          minHeight: 0,
          paddingTop: 8,
          paddingBottom: 8,
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            width: qrSide + QR_QUIET_PX * 2,
            height: qrSide + QR_QUIET_PX * 2,
            padding: QR_QUIET_PX,
            boxSizing: "border-box",
            background: "#FFFFFF",
            display: "grid",
            placeItems: "center",
            flexShrink: 0,
          }}
        >
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt=""
              width={qrSide}
              height={qrSide}
              style={{
                display: "block",
                width: qrSide,
                height: qrSide,
                maxWidth: qrSide,
                maxHeight: qrSide,
                objectFit: "contain",
                objectPosition: "center",
                flexShrink: 0,
              }}
            />
          ) : (
            <span style={{ color: "#B0B0B0", fontSize: 22, fontWeight: 500 }}>QR</span>
          )}
        </div>
      </div>

      <p
        style={{
          margin: "4px 0 0",
          fontSize: FOOTER_PX,
          letterSpacing: "0.18em",
          fontWeight: 800,
          color: "#8A8A8A",
          textTransform: "uppercase",
          flexShrink: 0,
        }}
      >
        NFCMENU
      </p>
    </div>
  );
}
