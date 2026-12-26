"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  parsePrintableReviewMapsUrl,
  reviewFlyerCta,
  reviewFlyerPlatformLabel,
  type MarketingQrAssets,
  type ReviewLinkOk,
  type ReviewPlatform,
} from "@/lib/marketing-qr";
import {
  REVIEW_FLYER_HEIGHT,
  REVIEW_FLYER_WIDTH,
  ReviewFlyerCanvas,
} from "@/components/owner-marketing-review-flyer";
import { venueMarketingFileStem } from "@/lib/venue-public-url";
import { panelBtnGhostClass, panelBtnPrimaryClass, panelTextareaClass } from "@/components/admin-ui";
import { OwnerMarketingQrReveal } from "@/components/owner-marketing-qr-reveal";

type Notice = { tone: "error" | "success"; text: string };

type Props = {
  venueName: string;
  slug: string;
};

const PLATFORMS: ReviewPlatform[] = ["yandex", "2gis"];

function platformTitle(platform: ReviewPlatform) {
  return platform === "2gis" ? "2ГИС" : "Яндекс Карты";
}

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

function FlyerSlot({
  platform,
  url,
  fileStem,
}: {
  platform: ReviewPlatform;
  url: string;
  fileStem: string;
}) {
  const [qr, setQr] = useState<MarketingQrAssets | null>(null);
  const [busy, setBusy] = useState<"png" | "pdf" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const flyerRef = useRef<HTMLDivElement | null>(null);
  const tag = platform === "2gis" ? "2gis" : "yandex";
  const qrDataUrl = qr?.url === url ? qr.png : "";

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { generateMarketingQr } = await import("@/lib/marketing-qr-generate");
        const assets = await generateMarketingQr(url, {
          width: 1024,
          margin: 2,
          dark: "#000000",
          light: "#FFFFFF",
        });
        if (cancelled) return;
        setQr(assets);
        setNotice(null);
      } catch {
        if (cancelled) return;
        setQr(null);
        setNotice({ tone: "error", text: "Не удалось сгенерировать QR-код флаера." });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  const exportPng = async () => {
    if (!flyerRef.current || !qrDataUrl) {
      setNotice({ tone: "error", text: "Дождитесь генерации QR-кода." });
      return;
    }
    setBusy("png");
    setNotice(null);
    try {
      const dataUrl = await exportNodePng(
        flyerRef.current,
        REVIEW_FLYER_WIDTH,
        REVIEW_FLYER_HEIGHT,
      );
      downloadDataUrl(dataUrl, `${fileStem}-${tag}-review-flyer.png`);
      setNotice({ tone: "success", text: `PNG флаера · ${platformTitle(platform)} скачан.` });
    } catch {
      setNotice({ tone: "error", text: "Не удалось сохранить PNG флаера." });
    } finally {
      setBusy(null);
    }
  };

  const exportPdf = async () => {
    if (!flyerRef.current || !qrDataUrl) {
      setNotice({ tone: "error", text: "Дождитесь генерации QR-кода." });
      return;
    }
    setBusy("pdf");
    setNotice(null);
    try {
      const dataUrl = await exportNodePng(
        flyerRef.current,
        REVIEW_FLYER_WIDTH,
        REVIEW_FLYER_HEIGHT,
      );
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "mm",
        format: "a4",
        compress: true,
      });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const flyerRatio = REVIEW_FLYER_WIDTH / REVIEW_FLYER_HEIGHT;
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
      pdf.save(`${fileStem}-${tag}-review-flyer.pdf`);
      setNotice({ tone: "success", text: `PDF флаера · ${platformTitle(platform)} скачан.` });
    } catch {
      setNotice({ tone: "error", text: "Не удалось сохранить PDF флаера." });
    } finally {
      setBusy(null);
    }
  };

  const previewScale = 280 / REVIEW_FLYER_WIDTH;

  return (
    <div className="grid min-w-0 gap-3 rounded-2xl border border-line bg-background p-3 sm:p-4">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">Флаер · {platformTitle(platform)}</p>
        <p className="mt-1 break-all text-[13px] leading-5 text-muted">
          QR:{" "}
          <a href={url} target="_blank" rel="noopener noreferrer" className="text-accent underline">
            {url}
          </a>
        </p>
        <p className="mt-1 text-[13px] leading-5 text-muted">
          {reviewFlyerCta()} · {reviewFlyerPlatformLabel(platform)}
        </p>
      </div>

      <OwnerMarketingQrReveal>
        <div className="mx-auto max-w-full overflow-hidden">
          <div
            style={{
              width: REVIEW_FLYER_WIDTH * previewScale,
              height: REVIEW_FLYER_HEIGHT * previewScale,
            }}
          >
            <div
              style={{
                width: REVIEW_FLYER_WIDTH,
                height: REVIEW_FLYER_HEIGHT,
                transform: `scale(${previewScale})`,
                transformOrigin: "top left",
              }}
            >
              <ReviewFlyerCanvas ref={flyerRef} platform={platform} qrDataUrl={qrDataUrl} />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            disabled={Boolean(busy) || !qrDataUrl}
            onClick={() => void exportPng()}
            className={`${panelBtnPrimaryClass} w-full sm:w-auto`}
          >
            {busy === "png" ? "Готовим PNG…" : "Скачать флаер PNG"}
          </button>
          <button
            type="button"
            disabled={Boolean(busy) || !qrDataUrl}
            onClick={() => void exportPdf()}
            className={`${panelBtnGhostClass} w-full sm:w-auto`}
          >
            {busy === "pdf" ? "Готовим PDF…" : "Скачать флаер PDF"}
          </button>
        </div>
      </OwnerMarketingQrReveal>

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

/** Review QR flyers for Yandex Maps / 2GIS — link paste + preview + PNG/PDF. */
export function OwnerMarketingReviewFlyers({ venueName, slug }: Props) {
  const [rawUrl, setRawUrl] = useState("");
  const [platformLinks, setPlatformLinks] = useState<Partial<Record<ReviewPlatform, string>>>({});

  const parsed = useMemo(() => parsePrintableReviewMapsUrl(rawUrl), [rawUrl]);
  const link: ReviewLinkOk | null = parsed.ok ? parsed : null;
  const platform: ReviewPlatform | null = link?.platform ?? null;
  const fileStem = useMemo(() => venueMarketingFileStem(slug, venueName), [slug, venueName]);

  useEffect(() => {
    if (!link) return;
    setPlatformLinks((current) => {
      if (current[link.platform] === link.url) return current;
      return { ...current, [link.platform]: link.url };
    });
  }, [link]);

  const active = useMemo(
    () => PLATFORMS.filter((item) => Boolean(platformLinks[item]?.trim())),
    [platformLinks],
  );

  return (
    <div className="grid min-w-0 gap-5 border-t border-line pt-6">
      <div className="min-w-0">
        <p className="panel-eyebrow text-accent">Флаер для отзывов · Яндекс Карты и 2ГИС</p>
        <p className="mt-2 text-sm leading-6 text-muted">
          Вставьте ссылку или текст со ссылкой на заведение — платформа определится по адресу, QR и
          подпись обновятся сами. Можно по очереди добавить Яндекс Карты и 2ГИС. Данные хранятся
          только в этом сеансе.
        </p>
      </div>

      <label className="grid min-w-0 gap-2 text-sm">
        <span className="font-medium text-foreground">Ссылка на Яндекс Карты или 2ГИС</span>
        <textarea
          value={rawUrl}
          rows={3}
          onChange={(event) => setRawUrl(event.target.value)}
          placeholder="https://yandex.ru/maps/... или https://2gis.ru/..."
          className={`${panelTextareaClass} min-h-[6.5rem] w-full min-w-0 break-all`}
          spellCheck={false}
          autoComplete="off"
          inputMode="url"
        />
        <span className="text-[13px] leading-5 text-muted">
          Вставьте ссылку или текст со ссылкой — платформа определится автоматически.
        </span>
      </label>

      {rawUrl.trim() ? (
        link ? (
          <div className="grid min-w-0 gap-1 text-sm text-muted" role="status">
            <p>
              Платформа:{" "}
              <span className="font-semibold text-foreground">{platformTitle(platform!)}</span>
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

      {active.length > 0 ? (
        <div className="grid min-w-0 gap-5">
          <p className="text-sm leading-6 text-muted">
            {active.length === 2
              ? "Доступны оба флаера — Яндекс Карты и 2ГИС."
              : `Показан флаер для ${platformTitle(active[0]!)}.`}
          </p>
          {active.map((item) => (
            <FlyerSlot
              key={item}
              platform={item}
              url={platformLinks[item]!}
              fileStem={fileStem}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
