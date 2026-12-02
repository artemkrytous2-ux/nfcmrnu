"use client";

import { forwardRef, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { menuPhotoUrl } from "@/lib/photos";
import { menuThemeClass, type MenuTheme } from "@/lib/menu-theme";
import {
  parseReviewPlatformUrl,
  reviewPlatformStyle,
  type MarketingQrAssets,
  type ReviewLinkOk,
  type ReviewPlatform,
} from "@/lib/marketing-qr";
import { venueMarketingFileStem, venuePublicMenuUrl } from "@/lib/venue-public-url";

const FLYER_WIDTH = 1080;
const FLYER_HEIGHT = 1920;
const REVIEW_WIDTH = 1080;
const REVIEW_HEIGHT = 1440;
const APP_ICON_SIZE = 118;
const APP_ICON_RADIUS = 27;
const DEFAULT_HEADLINE = "Меню и заказ онлайн";
const DEFAULT_CTA = "Заказывайте заранее — забирайте без ожидания";
const QR_HINT = "Наведите камеру и откройте меню";
const APP_HINT = "Установите приложение заведения и заказывайте удобнее";

type OwnerMarketingProps = {
  venueName: string;
  bannerSrc: string;
  hasBanner: boolean;
  theme: MenuTheme;
  slug: string;
  published: boolean;
  pwaName: string;
  pwaIconPath: string;
  pwaStorage: "ready" | "missing";
  /** When true, section starts expanded (used after lazy mount on user click). */
  defaultOpen?: boolean;
};

type Notice = { tone: "error" | "success"; text: string };

function downloadDataUrl(dataUrl: string, fileName: string) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  downloadDataUrl(url, fileName);
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

async function exportNodePng(node: HTMLElement, width: number, height: number) {
  const { toPng } = await import("html-to-image");
  return toPng(node, {
    cacheBust: true,
    pixelRatio: 2,
    width,
    height,
    style: {
      transform: "none",
      width: `${width}px`,
      height: `${height}px`,
    },
  });
}

async function exportNodePdf(
  node: HTMLElement,
  width: number,
  height: number,
  fileName: string,
) {
  const dataUrl = await exportNodePng(node, width, height);
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
    compress: true,
  });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const flyerRatio = width / height;
  const pageRatio = pageW / pageH;
  let drawW = pageW;
  let drawH = pageH;
  let offsetX = 0;
  let offsetY = 0;
  if (flyerRatio > pageRatio) {
    drawW = pageW;
    drawH = pageW / flyerRatio;
    offsetY = (pageH - drawH) / 2;
  } else {
    drawH = pageH;
    drawW = pageH * flyerRatio;
    offsetX = (pageW - drawW) / 2;
  }
  pdf.addImage(dataUrl, "PNG", offsetX, offsetY, drawW, drawH, undefined, "FAST");
  pdf.save(fileName);
  return dataUrl;
}

function PreviewFrame({
  width,
  height,
  maxPreview = 320,
  children,
}: {
  width: number;
  height: number;
  maxPreview?: number;
  children: ReactNode;
}) {
  const previewW = Math.min(maxPreview, width);
  const scale = previewW / width;
  return (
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
  );
}

export function OwnerMarketingSection({
  venueName,
  bannerSrc,
  hasBanner,
  theme,
  slug,
  published,
  pwaName,
  pwaIconPath,
  pwaStorage,
  defaultOpen = false,
}: OwnerMarketingProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [headline, setHeadline] = useState(DEFAULT_HEADLINE);
  const [cta, setCta] = useState(DEFAULT_CTA);
  const [wantBanner, setWantBanner] = useState(true);
  const [wantApp, setWantApp] = useState(true);
  const [qrPayload, setQrPayload] = useState<MarketingQrAssets | null>(null);
  const [busy, setBusy] = useState<"png" | "pdf" | "qr-png" | "qr-svg" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const flyerRef = useRef<HTMLDivElement | null>(null);

  const [reviewRaw, setReviewRaw] = useState("");
  const [reviewQr, setReviewQr] = useState<MarketingQrAssets | null>(null);
  const [reviewBusy, setReviewBusy] = useState<"png" | "pdf" | "qr-png" | "qr-svg" | null>(null);
  const [reviewNotice, setReviewNotice] = useState<Notice | null>(null);
  const reviewFlyerRef = useRef<HTMLDivElement | null>(null);

  const menuUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    if (!slug.trim() || !published) return "";
    return venuePublicMenuUrl(window.location.origin, slug);
  }, [slug, published]);

  const fileStem = useMemo(
    () => venueMarketingFileStem(slug, venueName),
    [slug, venueName],
  );

  const reviewParsed = useMemo(() => parseReviewPlatformUrl(reviewRaw), [reviewRaw]);
  const reviewLink: ReviewLinkOk | null = reviewParsed.ok ? reviewParsed : null;

  const appIconSrc = pwaIconPath ? menuPhotoUrl(pwaIconPath) : "";
  const appTitle = (pwaName.trim() || venueName.trim() || "Приложение").slice(0, 40);
  const canShowAppBlock = pwaStorage === "ready" && Boolean(appIconSrc);
  const bannerEnabled = wantBanner && hasBanner && Boolean(bannerSrc);
  const appEnabled = wantApp && canShowAppBlock;
  const qrDataUrl = qrPayload?.url === menuUrl ? qrPayload.png : "";
  const qrSvg = qrPayload?.url === menuUrl ? qrPayload.svg : "";
  const reviewQrDataUrl =
    reviewLink && reviewQr?.url === reviewLink.url ? reviewQr.png : "";
  const reviewQrSvg =
    reviewLink && reviewQr?.url === reviewLink.url ? reviewQr.svg : "";

  // QR generation (and `qrcode`) only after the section is opened.
  useEffect(() => {
    if (!open || !menuUrl) return;
    let cancelled = false;

    void (async () => {
      try {
        const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
        const assets = await generateMarketingQr(menuUrl);
        if (cancelled) return;
        setQrPayload(assets);
      } catch {
        if (cancelled) return;
        setQrPayload(null);
        setNotice({ tone: "error", text: "Не удалось сгенерировать QR-код." });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, menuUrl]);

  useEffect(() => {
    if (!open || !reviewLink) {
      return;
    }
    let cancelled = false;

    void (async () => {
      try {
        const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
        const assets = await generateMarketingQr(reviewLink.url);
        if (cancelled) return;
        setReviewQr(assets);
        setReviewNotice(null);
      } catch {
        if (cancelled) return;
        setReviewQr(null);
        setReviewNotice({ tone: "error", text: "Не удалось сгенерировать QR-код для отзывов." });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, reviewLink]);

  const exportFlyerPng = async () => {
    if (!flyerRef.current || !menuUrl || !qrDataUrl) {
      setNotice({ tone: "error", text: "Сначала опубликуйте страницу заведения." });
      return;
    }
    setBusy("png");
    setNotice(null);
    try {
      const dataUrl = await exportNodePng(flyerRef.current, FLYER_WIDTH, FLYER_HEIGHT);
      downloadDataUrl(dataUrl, `${fileStem}.png`);
      setNotice({ tone: "success", text: "PNG макета скачан." });
    } catch {
      setNotice({
        tone: "error",
        text: "Не удалось сохранить PNG. Проверьте баннер и иконку, затем попробуйте снова.",
      });
    } finally {
      setBusy(null);
    }
  };

  const exportFlyerPdf = async () => {
    if (!flyerRef.current || !menuUrl || !qrDataUrl) {
      setNotice({ tone: "error", text: "Сначала опубликуйте страницу заведения." });
      return;
    }
    setBusy("pdf");
    setNotice(null);
    try {
      await exportNodePdf(flyerRef.current, FLYER_WIDTH, FLYER_HEIGHT, `${fileStem}.pdf`);
      setNotice({ tone: "success", text: "PDF для печати скачан." });
    } catch {
      setNotice({
        tone: "error",
        text: "Не удалось сохранить PDF. Проверьте баннер и иконку, затем попробуйте снова.",
      });
    } finally {
      setBusy(null);
    }
  };

  const exportQrPng = async () => {
    if (!qrDataUrl) {
      setNotice({ tone: "error", text: "QR-код пока недоступен." });
      return;
    }
    setBusy("qr-png");
    setNotice(null);
    try {
      downloadDataUrl(qrDataUrl, `${fileStem}-qr.png`);
      setNotice({ tone: "success", text: "QR-код PNG скачан." });
    } finally {
      setBusy(null);
    }
  };

  const exportQrSvg = async () => {
    if (!qrSvg) {
      setNotice({ tone: "error", text: "QR-код пока недоступен." });
      return;
    }
    setBusy("qr-svg");
    setNotice(null);
    try {
      const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
      downloadBlob(blob, `${fileStem}-qr.svg`);
      setNotice({ tone: "success", text: "QR-код SVG скачан." });
    } finally {
      setBusy(null);
    }
  };

  const exportReviewFlyerPng = async () => {
    if (!reviewFlyerRef.current || !reviewLink || !reviewQrDataUrl) {
      setReviewNotice({
        tone: "error",
        text: "Вставьте корректную ссылку 2ГИС или Яндекс Карт.",
      });
      return;
    }
    setReviewBusy("png");
    setReviewNotice(null);
    try {
      const dataUrl = await exportNodePng(reviewFlyerRef.current, REVIEW_WIDTH, REVIEW_HEIGHT);
      downloadDataUrl(dataUrl, `${fileStem}-reviews.png`);
      setReviewNotice({ tone: "success", text: "PNG макета отзывов скачан." });
    } catch {
      setReviewNotice({ tone: "error", text: "Не удалось сохранить PNG макета отзывов." });
    } finally {
      setReviewBusy(null);
    }
  };

  const exportReviewFlyerPdf = async () => {
    if (!reviewFlyerRef.current || !reviewLink || !reviewQrDataUrl) {
      setReviewNotice({
        tone: "error",
        text: "Вставьте корректную ссылку 2ГИС или Яндекс Карт.",
      });
      return;
    }
    setReviewBusy("pdf");
    setReviewNotice(null);
    try {
      await exportNodePdf(
        reviewFlyerRef.current,
        REVIEW_WIDTH,
        REVIEW_HEIGHT,
        `${fileStem}-reviews.pdf`,
      );
      setReviewNotice({ tone: "success", text: "PDF макета отзывов скачан." });
    } catch {
      setReviewNotice({ tone: "error", text: "Не удалось сохранить PDF макета отзывов." });
    } finally {
      setReviewBusy(null);
    }
  };

  const exportReviewQrPng = async () => {
    if (!reviewQrDataUrl || !reviewLink) {
      setReviewNotice({ tone: "error", text: "QR-код отзывов пока недоступен." });
      return;
    }
    setReviewBusy("qr-png");
    setReviewNotice(null);
    try {
      downloadDataUrl(reviewQrDataUrl, `${fileStem}-reviews-qr.png`);
      setReviewNotice({ tone: "success", text: "QR-код отзывов PNG скачан." });
    } finally {
      setReviewBusy(null);
    }
  };

  const exportReviewQrSvg = async () => {
    if (!reviewQrSvg || !reviewLink) {
      setReviewNotice({ tone: "error", text: "QR-код отзывов пока недоступен." });
      return;
    }
    setReviewBusy("qr-svg");
    setReviewNotice(null);
    try {
      const blob = new Blob([reviewQrSvg], { type: "image/svg+xml;charset=utf-8" });
      downloadBlob(blob, `${fileStem}-reviews-qr.svg`);
      setReviewNotice({ tone: "success", text: "QR-код отзывов SVG скачан." });
    } finally {
      setReviewBusy(null);
    }
  };

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-line bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left"
      >
        <span className="font-medium">Маркетинг</span>
        <ChevronDown className={`size-5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="grid gap-8 border-t border-line px-4 py-5">
          <div className="grid gap-5">
            <div>
              <p className="text-xs font-medium tracking-[0.16em] text-accent uppercase">QR-код меню</p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Рекламный макет с QR-кодом на публичную страницу заведения. Настройки хранятся только
                в этом сеансе и не сохраняются в базу.
              </p>
            </div>

            {!menuUrl ? (
              <p className="text-sm text-[#e2b2a2]" role="alert">
                Опубликуйте страницу заведения, чтобы сгенерировать рабочий QR-код.
              </p>
            ) : (
              <p className="break-all text-sm text-muted">
                QR ведёт на:{" "}
                <a href={menuUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline">
                  {menuUrl}
                </a>
              </p>
            )}

            <div className="grid gap-4">
              <label className="grid gap-2 text-sm">
                <span className="text-muted">Рекламный заголовок</span>
                <input
                  value={headline}
                  maxLength={80}
                  onChange={(event) => setHeadline(event.target.value.slice(0, 80))}
                  className="h-12 w-full rounded-2xl border border-line bg-background px-4 text-sm text-foreground outline-none focus:border-accent/60"
                />
              </label>
              <label className="grid gap-2 text-sm">
                <span className="text-muted">Призыв к действию</span>
                <textarea
                  value={cta}
                  maxLength={140}
                  onChange={(event) => setCta(event.target.value.slice(0, 140))}
                  className="min-h-24 w-full resize-y rounded-2xl border border-line bg-background px-4 py-3 text-sm text-foreground outline-none focus:border-accent/60"
                />
              </label>
              <label className={`flex items-center gap-3 text-sm ${hasBanner ? "" : "opacity-60"}`}>
                <input
                  type="checkbox"
                  checked={bannerEnabled}
                  disabled={!hasBanner}
                  onChange={(event) => setWantBanner(event.target.checked)}
                  className="size-4 accent-[#3dbe7a]"
                />
                Показывать баннер
                {!hasBanner ? <span className="text-muted">(сначала загрузите баннер)</span> : null}
              </label>
              {canShowAppBlock ? (
                <label className="flex items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={appEnabled}
                    onChange={(event) => setWantApp(event.target.checked)}
                    className="size-4 accent-[#3dbe7a]"
                  />
                  Блок «Установите приложение»
                </label>
              ) : (
                <p className="text-sm text-muted">
                  Блок приложения скрыт: загрузите иконку в разделе «Моё приложение», чтобы гости могли
                  установить PWA с публичной страницы.
                </p>
              )}
            </div>

            <div>
              <p className="text-xs font-medium tracking-[0.16em] text-accent uppercase">Предпросмотр</p>
              <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-background p-3">
                <PreviewFrame width={FLYER_WIDTH} height={FLYER_HEIGHT}>
                  <FlyerCanvas
                    ref={flyerRef}
                    theme={theme}
                    venueName={venueName}
                    headline={headline.trim() || DEFAULT_HEADLINE}
                    cta={cta.trim() || DEFAULT_CTA}
                    bannerSrc={bannerEnabled ? bannerSrc : ""}
                    qrDataUrl={qrDataUrl}
                    showApp={appEnabled}
                    appIconSrc={appIconSrc}
                    appTitle={appTitle}
                  />
                </PreviewFrame>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <button
                type="button"
                disabled={Boolean(busy) || !menuUrl || !qrDataUrl}
                onClick={() => void exportFlyerPng()}
                className="h-12 rounded-full bg-accent px-5 text-sm font-medium text-[#062117] disabled:opacity-60"
              >
                {busy === "png" ? "Готовим PNG…" : "Скачать макет PNG"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !menuUrl || !qrDataUrl}
                onClick={() => void exportFlyerPdf()}
                className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
              >
                {busy === "pdf" ? "Готовим PDF…" : "Скачать макет PDF"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !qrDataUrl}
                onClick={() => void exportQrPng()}
                className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
              >
                {busy === "qr-png" ? "…" : "QR PNG"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !qrSvg}
                onClick={() => void exportQrSvg()}
                className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
              >
                {busy === "qr-svg" ? "…" : "QR SVG"}
              </button>
            </div>

            {notice ? (
              <p
                className={`text-sm ${notice.tone === "error" ? "text-[#e2b2a2]" : "text-accent"}`}
                role={notice.tone === "error" ? "alert" : "status"}
              >
                {notice.text}
              </p>
            ) : null}
          </div>

          <div className="grid gap-5 border-t border-line pt-6">
            <div>
              <p className="text-xs font-medium tracking-[0.16em] text-accent uppercase">
                QR-код для отзывов
              </p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Компактный макет со ссылкой на отзывы в 2ГИС или Яндекс Картах. Ссылка хранится только
                в этом сеансе.
              </p>
            </div>

            <label className="grid gap-2 text-sm">
              <span className="text-muted">Ссылка на отзывы</span>
              <input
                value={reviewRaw}
                onChange={(event) => {
                  setReviewRaw(event.target.value);
                  setReviewNotice(null);
                }}
                placeholder="https://2gis.ru/... или https://yandex.ru/maps/..."
                className="h-12 w-full rounded-2xl border border-line bg-background px-4 text-sm text-foreground outline-none focus:border-accent/60"
              />
            </label>

            {reviewRaw.trim() ? (
              reviewLink ? (
                <p className="text-sm text-accent" role="status">
                  Площадка: {reviewLink.label}
                </p>
              ) : (
                <p className="text-sm text-[#e2b2a2]" role="alert">
                  {reviewParsed.ok ? "" : reviewParsed.message}
                </p>
              )
            ) : null}

            {reviewLink ? (
              <>
                <p className="break-all text-sm text-muted">
                  QR ведёт на:{" "}
                  <a
                    href={reviewLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline"
                  >
                    {reviewLink.url}
                  </a>
                </p>

                <div>
                  <p className="text-xs font-medium tracking-[0.16em] text-accent uppercase">
                    Предпросмотр
                  </p>
                  <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-background p-3">
                    <PreviewFrame width={REVIEW_WIDTH} height={REVIEW_HEIGHT} maxPreview={300}>
                      <ReviewFlyerCanvas
                        ref={reviewFlyerRef}
                        platform={reviewLink.platform}
                        platformLabel={reviewLink.label}
                        venueName={venueName}
                        cta={reviewLink.cta}
                        qrDataUrl={reviewQrDataUrl}
                      />
                    </PreviewFrame>
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <button
                    type="button"
                    disabled={Boolean(reviewBusy) || !reviewQrDataUrl}
                    onClick={() => void exportReviewFlyerPng()}
                    className="h-12 rounded-full bg-accent px-5 text-sm font-medium text-[#062117] disabled:opacity-60"
                  >
                    {reviewBusy === "png" ? "Готовим PNG…" : "Скачать макет PNG"}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(reviewBusy) || !reviewQrDataUrl}
                    onClick={() => void exportReviewFlyerPdf()}
                    className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
                  >
                    {reviewBusy === "pdf" ? "Готовим PDF…" : "Скачать макет PDF"}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(reviewBusy) || !reviewQrDataUrl}
                    onClick={() => void exportReviewQrPng()}
                    className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
                  >
                    {reviewBusy === "qr-png" ? "…" : "QR PNG"}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(reviewBusy) || !reviewQrSvg}
                    onClick={() => void exportReviewQrSvg()}
                    className="h-12 rounded-full border border-line px-5 text-sm disabled:opacity-60"
                  >
                    {reviewBusy === "qr-svg" ? "…" : "QR SVG"}
                  </button>
                </div>
              </>
            ) : null}

            {reviewNotice ? (
              <p
                className={`text-sm ${reviewNotice.tone === "error" ? "text-[#e2b2a2]" : "text-accent"}`}
                role={reviewNotice.tone === "error" ? "alert" : "status"}
              >
                {reviewNotice.text}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

const FlyerCanvas = forwardRef<
  HTMLDivElement,
  {
    theme: MenuTheme;
    venueName: string;
    headline: string;
    cta: string;
    bannerSrc: string;
    qrDataUrl: string;
    showApp: boolean;
    appIconSrc: string;
    appTitle: string;
  }
>(function FlyerCanvas(
  { theme, venueName, headline, cta, bannerSrc, qrDataUrl, showApp, appIconSrc, appTitle },
  ref,
) {
  return (
    <div
      ref={ref}
      className={`guest ${menuThemeClass(theme)} box-border flex flex-col overflow-hidden`}
      style={{
        width: FLYER_WIDTH,
        height: FLYER_HEIGHT,
        background: "var(--background)",
        color: "var(--foreground)",
      }}
    >
      {bannerSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={bannerSrc}
          alt=""
          crossOrigin="anonymous"
          style={{
            width: "100%",
            height: 420,
            objectFit: "cover",
            background: "var(--menu-banner)",
            display: "block",
          }}
        />
      ) : (
        <div
          style={{
            width: "100%",
            height: 160,
            background: "var(--menu-banner)",
            borderBottom: "1px solid var(--menu-banner-line)",
          }}
        />
      )}

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          padding: "64px 72px 72px",
          boxSizing: "border-box",
          textAlign: "center",
        }}
      >
        <p
          style={{
            margin: 0,
            fontSize: 28,
            letterSpacing: "0.18em",
            textTransform: "uppercase",
            color: "var(--accent)",
            fontWeight: 600,
          }}
        >
          NFCMENU
        </p>
        <h1
          style={{
            margin: "28px 0 0",
            fontSize: 64,
            lineHeight: 1.1,
            fontWeight: 800,
            maxWidth: 900,
          }}
        >
          {venueName.trim() || "Заведение"}
        </h1>
        <p
          style={{
            margin: "28px 0 0",
            fontSize: 40,
            lineHeight: 1.25,
            fontWeight: 600,
            maxWidth: 860,
          }}
        >
          {headline}
        </p>

        <div
          style={{
            marginTop: 56,
            width: 440,
            height: 440,
            borderRadius: 36,
            background: "#ffffff",
            display: "grid",
            placeItems: "center",
            padding: 24,
            boxSizing: "border-box",
            boxShadow: "0 24px 60px rgba(0,0,0,0.25)",
          }}
        >
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qrDataUrl} alt="QR-код меню" width={392} height={392} style={{ display: "block" }} />
          ) : (
            <span style={{ color: "#888", fontSize: 24 }}>QR</span>
          )}
        </div>

        <p style={{ margin: "28px 0 0", fontSize: 28, color: "var(--muted)" }}>{QR_HINT}</p>
        <p
          style={{
            margin: "36px 0 0",
            fontSize: 34,
            lineHeight: 1.35,
            fontWeight: 600,
            maxWidth: 860,
          }}
        >
          {cta}
        </p>

        {showApp && appIconSrc ? (
          <div
            style={{
              marginTop: "auto",
              display: "flex",
              alignItems: "center",
              gap: 24,
              padding: "28px 32px",
              borderRadius: 28,
              background: "var(--card)",
              border: "1px solid var(--line)",
              width: "100%",
              maxWidth: 860,
              boxSizing: "border-box",
              textAlign: "left",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={appIconSrc}
              alt=""
              crossOrigin="anonymous"
              width={APP_ICON_SIZE}
              height={APP_ICON_SIZE}
              style={{
                width: APP_ICON_SIZE,
                height: APP_ICON_SIZE,
                borderRadius: APP_ICON_RADIUS,
                objectFit: "cover",
                background: "var(--menu-photo)",
                flexShrink: 0,
              }}
            />
            <div style={{ minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>{appTitle}</p>
              <p style={{ margin: "10px 0 0", fontSize: 24, lineHeight: 1.35, color: "var(--muted)" }}>
                {APP_HINT}
              </p>
            </div>
          </div>
        ) : (
          <div style={{ marginTop: "auto", height: 1 }} />
        )}
      </div>
    </div>
  );
});

const ReviewFlyerCanvas = forwardRef<
  HTMLDivElement,
  {
    platform: ReviewPlatform;
    platformLabel: string;
    venueName: string;
    cta: string;
    qrDataUrl: string;
  }
>(function ReviewFlyerCanvas({ platform, platformLabel, venueName, cta, qrDataUrl }, ref) {
  const style = reviewPlatformStyle(platform);
  return (
    <div
      ref={ref}
      className="box-border flex flex-col overflow-hidden"
      style={{
        width: REVIEW_WIDTH,
        height: REVIEW_HEIGHT,
        background: "#FFFFFF",
        color: style.foreground,
      }}
    >
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: "72px 64px",
          boxSizing: "border-box",
          textAlign: "center",
          gap: 32,
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "18px 22px",
            borderRadius: 28,
            background: style.accentSoft,
            border: `1px solid ${style.accent}`,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={style.emblemSrc}
            alt={style.emblemAlt}
            width={style.emblemWidth}
            height={style.emblemHeight}
            style={{
              width: style.emblemWidth,
              height: style.emblemHeight,
              objectFit: "contain",
              display: "block",
            }}
          />
        </div>

        <p
          style={{
            margin: 0,
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: "0.04em",
            color: style.muted,
          }}
        >
          {platformLabel}
        </p>

        <h1
          style={{
            margin: 0,
            fontSize: 56,
            lineHeight: 1.15,
            fontWeight: 800,
            maxWidth: 880,
            color: "#1A1A1A",
          }}
        >
          {venueName.trim() || "Заведение"}
        </h1>

        <div
          style={{
            width: 460,
            height: 460,
            borderRadius: 36,
            background: "#FFFFFF",
            display: "grid",
            placeItems: "center",
            padding: 28,
            boxSizing: "border-box",
            border: "1px solid #E8E8E8",
          }}
        >
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt="QR-код для отзывов"
              width={404}
              height={404}
              style={{ display: "block" }}
            />
          ) : (
            <span style={{ color: "#888", fontSize: 24 }}>QR</span>
          )}
        </div>

        <p
          style={{
            margin: 0,
            fontSize: 36,
            lineHeight: 1.3,
            fontWeight: 700,
            maxWidth: 860,
            color: "#1A1A1A",
          }}
        >
          {cta}
        </p>

        <p style={{ margin: 0, fontSize: 24, color: style.muted }}>
          Наведите камеру телефона на код
        </p>
      </div>
    </div>
  );
});
