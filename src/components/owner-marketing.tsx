"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { menuPhotoBrowserUrl } from "@/lib/photos";
import { type MarketingQrAssets } from "@/lib/marketing-qr";
import { venueMarketingFileStem, venuePublicMenuUrl } from "@/lib/venue-public-url";
import { getSupabase } from "@/lib/supabase";
import { OwnerMarketingReviewFlyers } from "@/components/owner-marketing-review-flyers";
import { OwnerMarketingQrReveal } from "@/components/owner-marketing-qr-reveal";
import {
  ORDER_AHEAD_FLYER_HEIGHT,
  ORDER_AHEAD_FLYER_WIDTH,
  ORDER_AHEAD_OFFER_MAX_LENGTH,
  ORDER_AHEAD_OFFER_PLACEHOLDER,
  OrderAheadFlyerCanvas,
  formatOrderAheadDiscountLabel,
  normalizeOrderAheadDiscountInput,
} from "@/components/owner-marketing-order-ahead-flyer";
import { panelTextareaClass } from "@/components/admin-ui";

const DEFAULT_PWA_ICON = "/icons/icon-512.png";
const VENUE_PUSH_BODY_MAX = 180;

type VenuePushQuotaView = {
  activeRecipients: number;
  pushRecipients: number;
  telegramRecipients: number;
  used: number;
  remaining: number;
  limit: number;
  nextAvailableAt: string | null;
};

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
type MarketingTab = "push" | "qr";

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
  const [marketingTab, setMarketingTab] = useState<MarketingTab>("push");
  const [discountInput, setDiscountInput] = useState("");
  const [qrPayload, setQrPayload] = useState<MarketingQrAssets | null>(null);
  const [busy, setBusy] = useState<"ahead-png" | "ahead-pdf" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const orderAheadRef = useRef<HTMLDivElement | null>(null);

  const [pushQuota, setPushQuota] = useState<VenuePushQuotaView | null>(null);
  const [pushQuotaLoading, setPushQuotaLoading] = useState(false);
  const [pushQuotaError, setPushQuotaError] = useState("");
  const [pushBody, setPushBody] = useState("");
  const [pushSending, setPushSending] = useState(false);
  const [pushNotice, setPushNotice] = useState<Notice | null>(null);
  /** Reused on network/retry until a successful create is confirmed. */
  const pushIdempotencyKeyRef = useRef<string | null>(null);

  const menuUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    if (!slug.trim() || !published) return "";
    return venuePublicMenuUrl(window.location.origin, slug);
  }, [slug, published]);

  const fileStem = useMemo(
    () => venueMarketingFileStem(slug, venueName),
    [slug, venueName],
  );

  const customAppIconSrc = pwaIconPath.trim() ? menuPhotoBrowserUrl(pwaIconPath) : "";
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

  const refreshPushQuota = useCallback(async (): Promise<VenuePushQuotaView | null> => {
    setPushQuotaLoading(true);
    setPushQuotaError("");
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setPushQuota(null);
        setPushQuotaError("Войдите снова, чтобы отправить уведомление.");
        return null;
      }
      const response = await fetch("/api/owner/venue-push/quota", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok || !json || json.ok !== true) {
        setPushQuota(null);
        setPushQuotaError(
          typeof json?.message === "string" && json.message.trim()
            ? json.message.trim()
            : "Не удалось загрузить статистику уведомлений.",
        );
        return null;
      }
      const next: VenuePushQuotaView = {
        activeRecipients: asNonNegInt(json.activeRecipients),
        pushRecipients: asNonNegInt(json.pushRecipients),
        telegramRecipients: asNonNegInt(json.telegramRecipients),
        used: asNonNegInt(json.used),
        remaining: asNonNegInt(json.remaining),
        limit: asNonNegInt(json.limit) || 3,
        nextAvailableAt:
          typeof json.nextAvailableAt === "string" ? json.nextAvailableAt : null,
      };
      setPushQuota(next);
      return next;
    } catch {
      setPushQuota(null);
      setPushQuotaError("Не удалось загрузить статистику уведомлений.");
      return null;
    } finally {
      setPushQuotaLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) void refreshPushQuota();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, refreshPushQuota]);

  const sendVenuePushCampaign = async () => {
    if (pushSending) return;
    const text = pushBody.trim();
    if (!text || text.length > VENUE_PUSH_BODY_MAX) {
      setPushNotice({
        tone: "error",
        text: `Текст уведомления: от 1 до ${VENUE_PUSH_BODY_MAX} символов.`,
      });
      return;
    }
    if (!pushQuota || pushQuota.activeRecipients < 1) {
      setPushNotice({
        tone: "error",
        text: "Пока нет подписчиков на уведомления этого заведения.",
      });
      return;
    }
    if (pushQuota.remaining < 1) {
      setPushNotice({
        tone: "error",
        text: formatRateLimitedMessage(pushQuota.nextAvailableAt),
      });
      return;
    }

    if (!pushIdempotencyKeyRef.current) {
      pushIdempotencyKeyRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `push-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    const idempotencyKey = pushIdempotencyKeyRef.current;

    setPushSending(true);
    setPushNotice(null);
    try {
      const { data } = await getSupabase().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setPushNotice({ tone: "error", text: "Войдите снова и повторите отправку." });
        return;
      }

      const response = await fetch("/api/owner/venue-push/campaigns", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: text, idempotencyKey }),
        cache: "no-store",
      });
      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;

      if (!response.ok || !json || json.ok !== true) {
        const status = typeof json?.status === "string" ? json.status : "";
        const apiMessage =
          typeof json?.message === "string" && json.message.trim() ? json.message.trim() : "";
        if (status === "rate_limited") {
          const refreshed = await refreshPushQuota();
          setPushNotice({
            tone: "error",
            text: formatRateLimitedMessage(
              refreshed?.nextAvailableAt ?? pushQuota.nextAvailableAt,
              apiMessage || undefined,
            ),
          });
          // Confirmed server reject — next attempt is a new campaign.
          pushIdempotencyKeyRef.current = null;
          return;
        }
        if (status === "no_recipients") {
          await refreshPushQuota();
          setPushNotice({
            tone: "error",
            text: "Пока нет подписчиков на уведомления этого заведения.",
          });
          pushIdempotencyKeyRef.current = null;
          return;
        }
        // Network / 5xx: keep idempotency key for safe retry of the same campaign.
        if (response.status >= 500 || response.status === 0) {
          setPushNotice({
            tone: "error",
            text: apiMessage || "Сеть недоступна. Повторите отправку — тот же запрос не создаст дубликат.",
          });
          return;
        }
        setPushNotice({
          tone: "error",
          text: apiMessage || "Не удалось отправить уведомление.",
        });
        if (status === "invalid" || status === "forbidden" || status === "blocked" || status === "archived") {
          pushIdempotencyKeyRef.current = null;
        }
        return;
      }

      pushIdempotencyKeyRef.current = null;
      const alreadyExists = json.alreadyExists === true;
      const pushRecipients = asNonNegInt(json.pushRecipients);
      const telegramRecipients = asNonNegInt(json.telegramRecipients);
      setPushBody("");
      setPushNotice({
        tone: "success",
        text: alreadyExists
          ? "Рассылка уже была создана ранее — повтор не засчитан."
          : `Рассылка в очереди: Web Push ${pushRecipients}, Telegram ${telegramRecipients}.`,
      });
      await refreshPushQuota();
    } catch {
      setPushNotice({
        tone: "error",
        text: "Сеть недоступна. Повторите отправку — тот же запрос не создаст дубликат.",
      });
    } finally {
      setPushSending(false);
    }
  };

  const pushBodyLen = pushBody.trim().length;
  const pushCanSend = Boolean(
    pushQuota &&
      pushQuota.activeRecipients > 0 &&
      pushQuota.remaining > 0 &&
      pushBodyLen >= 1 &&
      pushBodyLen <= VENUE_PUSH_BODY_MAX &&
      !pushSending &&
      !pushQuotaLoading,
  );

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
          <div
            className="mb-5 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-card p-1"
            role="tablist"
            aria-label="Подразделы маркетинга"
          >
            <button
              type="button"
              role="tab"
              id="owner-marketing-tab-push"
              aria-selected={marketingTab === "push"}
              aria-controls="owner-marketing-panel-push"
              onClick={() => setMarketingTab("push")}
              className={`min-h-11 rounded-xl px-2 text-sm font-semibold transition ${
                marketingTab === "push"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              Рассылки
            </button>
            <button
              type="button"
              role="tab"
              id="owner-marketing-tab-qr"
              aria-selected={marketingTab === "qr"}
              aria-controls="owner-marketing-panel-qr"
              onClick={() => setMarketingTab("qr")}
              className={`min-h-11 rounded-xl px-2 text-sm font-semibold transition ${
                marketingTab === "qr"
                  ? "bg-accent text-[#062117] shadow-sm"
                  : "text-muted hover:text-foreground"
              }`}
            >
              QR
            </button>
          </div>

          {marketingTab === "push" ? (
            <div
              id="owner-marketing-panel-push"
              role="tabpanel"
              aria-labelledby="owner-marketing-tab-push"
              className="grid min-w-0 gap-5"
            >
              <div className="min-w-0">
                <p className="panel-eyebrow text-accent">Уведомления для клиентов</p>
                <p className="mt-2 text-sm leading-6 text-muted">
                  Одно сообщение уйдёт одновременно в Web Push и Telegram: Web Push — гостям с
                  согласием на акции, Telegram — тем, кто нажал «Старт» у бота заведения. Не больше{" "}
                  {pushQuota?.limit ?? 3} рассылок за 7 дней.
                </p>

                {pushQuotaLoading && !pushQuota ? (
                  <p className="mt-3 text-sm text-muted">Загружаем статистику…</p>
                ) : null}
                {pushQuotaError ? (
                  <p className="mt-3 text-sm panel-danger-text" role="alert">
                    {pushQuotaError}
                  </p>
                ) : null}

                {pushQuota ? (
                  <ul className="mt-3 grid gap-1 text-sm leading-6 text-muted">
                    <li>
                      Подписчики:{" "}
                      <span className="text-foreground">{pushQuota.activeRecipients}</span>
                      {" "}
                      · Web Push{" "}
                      <span className="text-foreground">{pushQuota.pushRecipients}</span>
                      {" "}
                      · Telegram{" "}
                      <span className="text-foreground">{pushQuota.telegramRecipients}</span>
                    </li>
                    <li>
                      Рассылки за 7 дней:{" "}
                      <span className="text-foreground">
                        {pushQuota.used} из {pushQuota.limit}
                      </span>
                      {pushQuota.remaining > 0 ? (
                        <>
                          {" "}
                          · осталось{" "}
                          <span className="text-foreground">{pushQuota.remaining}</span>
                        </>
                      ) : null}
                    </li>
                    {pushQuota.remaining < 1 ? (
                      <li>
                        Следующая рассылка:{" "}
                        <span className="text-foreground">
                          {formatNextAvailableAt(pushQuota.nextAvailableAt)}
                        </span>
                      </li>
                    ) : null}
                  </ul>
                ) : null}

                <label className="mt-4 grid min-w-0 gap-2 text-sm">
                  <span className="font-medium text-foreground">Текст акции</span>
                  <textarea
                    value={pushBody}
                    maxLength={VENUE_PUSH_BODY_MAX}
                    rows={4}
                    disabled={pushSending}
                    onChange={(event) => setPushBody(event.target.value.slice(0, VENUE_PUSH_BODY_MAX))}
                    className={`${panelTextareaClass} min-h-[6.5rem] w-full min-w-0 break-words`}
                    aria-describedby="venue-push-body-hint"
                    placeholder="Например: сегодня −20% на кофе до 18:00"
                  />
                  <span id="venue-push-body-hint" className="text-[13px] leading-5 text-muted">
                    До {VENUE_PUSH_BODY_MAX} символов. {pushBody.length} / {VENUE_PUSH_BODY_MAX}
                    {pushBody.length >= VENUE_PUSH_BODY_MAX
                      ? " — достигнут лимит длины."
                      : ""}
                  </span>
                </label>

                {pushQuota && pushQuota.activeRecipients < 1 ? (
                  <p className="mt-3 text-sm text-muted" role="status">
                    Пока нет подписчиков — отправка недоступна. Web Push: согласие после заказа;
                    Telegram: «Старт» у бота заведения.
                  </p>
                ) : null}

                <div className="mt-3">
                  <button
                    type="button"
                    disabled={!pushCanSend}
                    onClick={() => void sendVenuePushCampaign()}
                    className="panel-btn panel-btn-primary w-full sm:w-auto"
                  >
                    {pushSending ? "Отправляем…" : "Отправить уведомление"}
                  </button>
                </div>

                {pushNotice ? (
                  <p
                    className={`mt-3 text-sm ${
                      pushNotice.tone === "error" ? "panel-danger-text" : "text-accent"
                    }`}
                    role={pushNotice.tone === "error" ? "alert" : "status"}
                  >
                    {pushNotice.text}
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            <div
              id="owner-marketing-panel-qr"
              role="tabpanel"
              aria-labelledby="owner-marketing-tab-qr"
            >
              <div className="grid min-w-0 gap-5">
                <div className="min-w-0">
                  <p className="panel-eyebrow text-accent">Флаер «Заказывайте заранее!»</p>
                  <p className="mt-2 text-sm leading-6 text-muted">
                    Название и иконка подставляются из «Веб-приложение» и названия заведения. QR ведёт на ваше меню.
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
                  <span className="font-medium text-foreground">Текст скидочного предложения</span>
                  <textarea
                    value={discountInput}
                    placeholder={ORDER_AHEAD_OFFER_PLACEHOLDER}
                    maxLength={ORDER_AHEAD_OFFER_MAX_LENGTH}
                    rows={4}
                    onChange={(event) => setDiscountInput(normalizeOrderAheadDiscountInput(event.target.value))}
                    className={`${panelTextareaClass} min-h-[6.5rem] w-full min-w-0 break-words`}
                    aria-describedby="order-ahead-discount-hint"
                  />
                  <span id="order-ahead-discount-hint" className="text-[13px] leading-5 text-muted">
                    Свободная формулировка. Пустое поле — без блока предложения на флаере.
                    {discountInput.length > 0 ? ` ${discountInput.length} / ${ORDER_AHEAD_OFFER_MAX_LENGTH}` : ""}
                  </span>
                </label>

                <OwnerMarketingQrReveal>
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

              <OwnerMarketingReviewFlyers venueName={venueName} slug={slug} />
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

function asNonNegInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.floor(parsed));
  }
  return 0;
}

function formatNextAvailableAt(value: string | null | undefined): string {
  if (!value) return "после окончания текущего окна 7 дней";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "после окончания текущего окна 7 дней";
  try {
    return date.toLocaleString("ru-RU", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return date.toISOString();
  }
}

function formatRateLimitedMessage(
  nextAvailableAt: string | null | undefined,
  apiMessage?: string,
): string {
  const when = formatNextAvailableAt(nextAvailableAt);
  if (apiMessage && /лимит/i.test(apiMessage)) {
    return `${apiMessage} Следующая отправка: ${when}.`;
  }
  return `Лимит: не больше 3 рассылок за 7 дней. Следующая отправка: ${when}.`;
}
