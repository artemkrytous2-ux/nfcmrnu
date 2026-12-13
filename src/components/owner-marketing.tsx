"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { menuPhotoUrl } from "@/lib/photos";
import { type MarketingQrAssets } from "@/lib/marketing-qr";
import { venueMarketingFileStem, venuePublicMenuUrl } from "@/lib/venue-public-url";
import { OwnerMarketingReviewFlyers } from "@/components/owner-marketing-review-flyers";
import {
  ORDER_AHEAD_FLYER_HEIGHT,
  ORDER_AHEAD_FLYER_WIDTH,
  ORDER_AHEAD_OFFER_MAX_LENGTH,
  ORDER_AHEAD_OFFER_PLACEHOLDER,
  OrderAheadFlyerCanvas,
  formatOrderAheadDiscountLabel,
  normalizeOrderAheadDiscountInput,
} from "@/components/owner-marketing-order-ahead-flyer";

const DEFAULT_PWA_ICON = "/icons/icon-512.png";

type OwnerMarketingProps = {
  venueName: string;
  slug: string;
  published: boolean;
  pwaName: string;
  pwaIconPath: string;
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
  slug,
  published,
  pwaName,
  pwaIconPath,
  defaultOpen = false,
}: OwnerMarketingProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [discountInput, setDiscountInput] = useState("");
  const [qrPayload, setQrPayload] = useState<MarketingQrAssets | null>(null);
  const [busy, setBusy] = useState<"ahead-png" | "ahead-pdf" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const orderAheadRef = useRef<HTMLDivElement | null>(null);

  const menuUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    if (!slug.trim() || !published) return "";
    return venuePublicMenuUrl(window.location.origin, slug);
  }, [slug, published]);

  const fileStem = useMemo(
    () => venueMarketingFileStem(slug, venueName),
    [slug, venueName],
  );

  const customAppIconSrc = pwaIconPath.trim() ? menuPhotoUrl(pwaIconPath) : "";
  const appIconSrc = customAppIconSrc || DEFAULT_PWA_ICON;
  const appTitle = (pwaName.trim() || venueName.trim() || "Приложение").slice(0, 48);
  const qrDataUrl = qrPayload?.url === menuUrl ? qrPayload.png : "";
  const discountLabel = formatOrderAheadDiscountLabel(discountInput);

  useEffect(() => {
    if (!open || !menuUrl) return;
    let cancelled = false;

    void (async () => {
      try {
        const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
        const assets = await generateMarketingQr(menuUrl, { width: 1024, margin: 3 });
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

  const exportOrderAheadPng = async () => {
    if (!orderAheadRef.current || !menuUrl || !qrDataUrl) {
      setNotice({ tone: "error", text: "Сначала опубликуйте страницу заведения." });
      return;
    }
    setBusy("ahead-png");
    setNotice(null);
    try {
      const dataUrl = await exportNodePng(
        orderAheadRef.current,
        ORDER_AHEAD_FLYER_WIDTH,
        ORDER_AHEAD_FLYER_HEIGHT,
      );
      downloadDataUrl(dataUrl, `${fileStem}-order-ahead.png`);
      setNotice({ tone: "success", text: "PNG флаера «Заказывайте заранее!» скачан." });
    } catch {
      setNotice({
        tone: "error",
        text: "Не удалось сохранить PNG флаера. Проверьте иконку и попробуйте снова.",
      });
    } finally {
      setBusy(null);
    }
  };

  const exportOrderAheadPdf = async () => {
    if (!orderAheadRef.current || !menuUrl || !qrDataUrl) {
      setNotice({ tone: "error", text: "Сначала опубликуйте страницу заведения." });
      return;
    }
    setBusy("ahead-pdf");
    setNotice(null);
    try {
      await exportNodePdf(
        orderAheadRef.current,
        ORDER_AHEAD_FLYER_WIDTH,
        ORDER_AHEAD_FLYER_HEIGHT,
        `${fileStem}-order-ahead.pdf`,
      );
      setNotice({ tone: "success", text: "PDF флаера «Заказывайте заранее!» скачан." });
    } catch {
      setNotice({
        tone: "error",
        text: "Не удалось сохранить PDF флаера. Проверьте иконку и попробуйте снова.",
      });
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
              <p className="panel-eyebrow text-accent">Флаер «Заказывайте заранее!»</p>
              <p className="mt-2 text-sm leading-6 text-muted">
                Название и иконка подставляются из «Моё приложение» и названия заведения. QR ведёт на ваше меню.
                Текст предложения можно оставить пустым — блок на флаере скрывается. Настройки хранятся только в
                этом сеансе.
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

            <label className="grid min-w-0 gap-2 text-sm">
              <span className="text-muted">Текст скидочного предложения</span>
              <textarea
                value={discountInput}
                placeholder={ORDER_AHEAD_OFFER_PLACEHOLDER}
                maxLength={ORDER_AHEAD_OFFER_MAX_LENGTH}
                rows={3}
                onChange={(event) => setDiscountInput(normalizeOrderAheadDiscountInput(event.target.value))}
                className="panel-field min-h-[5.5rem] resize-y"
                aria-describedby="order-ahead-discount-hint"
              />
              <span id="order-ahead-discount-hint" className="text-[13px] leading-5 text-muted">
                Свободная формулировка. Пустое поле — без блока предложения на флаере.
                {discountInput.length > 0 ? ` ${discountInput.length} / ${ORDER_AHEAD_OFFER_MAX_LENGTH}` : ""}
              </span>
            </label>

            <div className="min-w-0">
              <p className="panel-eyebrow text-accent">Предпросмотр</p>
              <div className="mt-3 max-w-full overflow-hidden rounded-2xl border border-line bg-background p-3">
                <PreviewFrame width={ORDER_AHEAD_FLYER_WIDTH} height={ORDER_AHEAD_FLYER_HEIGHT}>
                  <OrderAheadFlyerCanvas
                    ref={orderAheadRef}
                    appTitle={appTitle}
                    appIconSrc={appIconSrc}
                    qrDataUrl={qrDataUrl}
                    discountLabel={discountLabel}
                  />
                </PreviewFrame>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <button
                type="button"
                disabled={Boolean(busy) || !menuUrl || !qrDataUrl}
                onClick={() => void exportOrderAheadPng()}
                className="panel-btn panel-btn-primary w-full sm:w-auto"
              >
                {busy === "ahead-png" ? "Готовим PNG…" : "Скачать флаер PNG"}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !menuUrl || !qrDataUrl}
                onClick={() => void exportOrderAheadPdf()}
                className="panel-btn panel-btn-ghost w-full sm:w-auto"
              >
                {busy === "ahead-pdf" ? "Готовим PDF…" : "Скачать флаер PDF"}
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

          <OwnerMarketingReviewFlyers venueName={venueName} slug={slug} />
        </div>
      ) : null}
    </section>
  );
}
