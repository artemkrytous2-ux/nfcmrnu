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
import { ChevronDown } from "lucide-react";
import { menuPhotoUrl } from "@/lib/photos";
import { menuThemeClass, type MenuTheme } from "@/lib/menu-theme";
import { type MarketingQrAssets } from "@/lib/marketing-qr";
import { venueMarketingFileStem, venuePublicMenuUrl } from "@/lib/venue-public-url";
import { OwnerYandexReviewCards } from "@/components/owner-yandex-review-cards";

const FLYER_WIDTH = 1080;
const FLYER_HEIGHT = 1920;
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

  const menuUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    if (!slug.trim() || !published) return "";
    return venuePublicMenuUrl(window.location.origin, slug);
  }, [slug, published]);

  const fileStem = useMemo(
    () => venueMarketingFileStem(slug, venueName),
    [slug, venueName],
  );

  const appIconSrc = pwaIconPath ? menuPhotoUrl(pwaIconPath) : "";
  const appTitle = (pwaName.trim() || venueName.trim() || "Приложение").slice(0, 40);
  const canShowAppBlock = pwaStorage === "ready" && Boolean(appIconSrc);
  const bannerEnabled = wantBanner && hasBanner && Boolean(bannerSrc);
  const appEnabled = wantApp && canShowAppBlock;
  const qrDataUrl = qrPayload?.url === menuUrl ? qrPayload.png : "";
  const qrSvg = qrPayload?.url === menuUrl ? qrPayload.svg : "";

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

  return (
    <section className="panel-card panel-card-flush mt-6">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="panel-collapse-trigger"
      >
        <span className="panel-section-title">Маркетинг</span>
        <ChevronDown className={`size-5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="panel-collapse-body min-w-0">
          <div className="grid min-w-0 gap-5">
            <div className="min-w-0">
              <p className="panel-eyebrow text-accent">Материалы для приложения</p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Рекламный макет с QR-кодом на публичную страницу заведения. Настройки хранятся только
                в этом сеансе и не сохраняются в базу.
              </p>
            </div>

            {!menuUrl ? (
              <p className="text-sm panel-danger-text" role="alert">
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

            <div className="grid min-w-0 gap-4">
              <label className="grid min-w-0 gap-2 text-sm">
                <span className="text-muted">Рекламный заголовок</span>
                <input
                  value={headline}
                  maxLength={80}
                  onChange={(event) => setHeadline(event.target.value.slice(0, 80))}
                  className="panel-field"
                />
              </label>
              <label className="grid min-w-0 gap-2 text-sm">
                <span className="text-muted">Призыв к действию</span>
                <textarea
                  value={cta}
                  maxLength={140}
                  onChange={(event) => setCta(event.target.value.slice(0, 140))}
                  className="panel-textarea"
                />
              </label>
              <label
                className={`flex min-w-0 items-start gap-3 text-sm leading-5 ${hasBanner ? "" : "opacity-60"}`}
              >
                <input
                  type="checkbox"
                  checked={bannerEnabled}
                  disabled={!hasBanner}
                  onChange={(event) => setWantBanner(event.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-[#3dbe7a]"
                />
                <span className="min-w-0">
                  Показывать баннер
                  {!hasBanner ? (
                    <span className="text-muted"> (сначала загрузите баннер)</span>
                  ) : null}
                </span>
              </label>
              {canShowAppBlock ? (
                <label className="flex min-w-0 items-start gap-3 text-sm leading-5">
                  <input
                    type="checkbox"
                    checked={appEnabled}
                    onChange={(event) => setWantApp(event.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-[#3dbe7a]"
                  />
                  <span className="min-w-0">Блок «Установите приложение»</span>
                </label>
              ) : (
                <p className="text-sm leading-6 text-muted">
                  Блок приложения скрыт: загрузите иконку в разделе «Моё приложение», чтобы гости могли
                  установить PWA с публичной страницы.
                </p>
              )}
            </div>

            <div className="min-w-0">
              <p className="panel-eyebrow text-accent">Предпросмотр</p>
              <div className="mt-3 max-w-full overflow-hidden rounded-2xl border border-line bg-background p-3">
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
                className="panel-btn panel-btn-primary w-full sm:w-auto"
              >
                {busy === "png" ? "Готовим PNG…" : "Скачать макет PNG"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !menuUrl || !qrDataUrl}
                onClick={() => void exportFlyerPdf()}
                className="panel-btn panel-btn-ghost w-full sm:w-auto"
              >
                {busy === "pdf" ? "Готовим PDF…" : "Скачать макет PDF"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !qrDataUrl}
                onClick={() => void exportQrPng()}
                className="panel-btn panel-btn-ghost w-full sm:w-auto"
              >
                {busy === "qr-png" ? "…" : "QR PNG"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !qrSvg}
                onClick={() => void exportQrSvg()}
                className="panel-btn panel-btn-ghost w-full sm:w-auto"
              >
                {busy === "qr-svg" ? "…" : "QR SVG"}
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

          <OwnerYandexReviewCards venueName={venueName} slug={slug} />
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
