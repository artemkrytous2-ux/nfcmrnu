"use client";

import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { AdminPanel } from "@/components/admin-panel";
import { refreshSuperadminInbox } from "@/components/superadmin-inbox-bell";
import { SuperadminMessagesPanel } from "@/components/superadmin-messages-panel";
import { SuperadminSubscriptionPanel } from "@/components/superadmin-subscription-panel";
import { businessKindChoices, type BusinessKind } from "@/lib/business-kind";
import {
  isActivationInboxStatus,
  SUPERADMIN_INBOX_FOCUS_EVENT,
  type SuperadminInboxFocusDetail,
} from "@/lib/superadmin-inbox";
import { isSubscriptionPeriodActive } from "@/lib/subscription-lifecycle";
import { getSupabase } from "@/lib/supabase";

const BUSINESS_MENU_WIDTH_PX = 224; // w-56
const BUSINESS_MENU_VIEWPORT_PAD = 8;
const BUSINESS_MENU_GAP_PX = 4;

type SectionId = "overview" | "venues" | "archive" | "requests" | "messages" | "create";

const SECTIONS: { id: SectionId; label: string }[] = [
  { id: "overview", label: "Обзор" },
  { id: "venues", label: "Заведения" },
  { id: "archive", label: "Архив" },
  { id: "requests", label: "Заявки" },
  { id: "messages", label: "Сообщения" },
  { id: "create", label: "Создать" },
];

type BusinessSubscriptionSummary = {
  planCode: string | null;
  endsAt: string;
  status: string;
  daysRemaining: number;
  statusLabel: string;
};

type Business = {
  id: string;
  name: string;
  slug: string;
  status: string;
  address?: string;
  hasOwner: boolean;
  isBlocked: boolean;
  isArchived: boolean;
  subscription?: BusinessSubscriptionSummary | null;
};

const CONNECTED_STRIP_PREVIEW = 4;

type ActivationRequest = {
  id: string;
  userId: string;
  planCode: string;
  planAmountRub: number;
  planDurationMonths: number;
  desiredSlug: string;
  contactPhone: string;
  preferredContact: string | null;
  mediaStatus?: "pending" | "ready" | "failed";
  venueName: string;
  status: string;
  errorMessage: string;
  businessId: string | null;
  createdAt: string;
};

type ConnectionLead = {
  id: string;
  contactPhone: string;
  offerCode: string;
  offerTitle: string;
  amountRub: number;
  sourceLabel: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
};

const statusLabel: Record<string, string> = {
  draft: "Черновик",
  demo: "Демо",
  active: "Рабочее",
};

const activationStatusLabel: Record<string, string> = {
  pending: "Ожидает",
  processing: "В обработке",
  activated: "Активирована",
  failed: "Ошибка",
  cancelled: "Отменена",
};

export function SuperadminHome() {
  const [businesses, setBusinesses] = useState<Business[] | null>(null);
  const [activationRequests, setActivationRequests] = useState<ActivationRequest[] | null>(null);
  const [activationError, setActivationError] = useState("");
  const [connectionLeads, setConnectionLeads] = useState<ConnectionLead[] | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [processingLeadId, setProcessingLeadId] = useState<string | null>(null);
  const [connectionNotice, setConnectionNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [siteKind, setSiteKind] = useState<BusinessKind>("food");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [action, setAction] = useState<{ id: string; kind: "archive" | "delete" | "owner" | "status" } | null>(null);
  const [actionError, setActionError] = useState("");
  const [slugConfirm, setSlugConfirm] = useState<Record<string, string>>({});
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [activateError, setActivateError] = useState("");
  const [activateNotice, setActivateNotice] = useState("");
  const [section, setSection] = useState<SectionId>("overview");
  const [venueQuery, setVenueQuery] = useState("");
  const [archiveQuery, setArchiveQuery] = useState("");
  const [requestQuery, setRequestQuery] = useState("");
  const [highlightTargetId, setHighlightTargetId] = useState<string | null>(null);
  const focusTargetRef = useRef<string | null>(null);
  const connectionLeadsRef = useRef(connectionLeads);
  const activationRequestsRef = useRef(activationRequests);
  const highlightClearRef = useRef<number | null>(null);
  const loadConnectionLeadsRef = useRef<() => Promise<void>>(async () => undefined);
  const loadActivationRequestsRef = useRef<() => Promise<void>>(async () => undefined);
  const scrollToInboxTargetRef = useRef<(elementId: string) => void>(() => undefined);

  const loadActivationRequests = useCallback(async () => {
    setActivationError("");
    // Soft refresh: keep previous rows visible until the new payload arrives.
    const result = await authorized("/api/superadmin/activation-requests");
    if (!result.ok) {
      setActivationError(result.message);
      return;
    }
    const rows = Array.isArray(result.payload.requests) ? result.payload.requests : null;
    if (!rows || rows.some((row) => !isActivationRequest(row))) {
      setActivationError("Не удалось загрузить заявки на активацию");
      return;
    }
    setActivationError("");
    setActivationRequests(rows);
  }, []);

  const loadConnectionLeads = useCallback(async () => {
    setConnectionError("");
    // Soft refresh: keep previous rows visible until the new payload arrives.
    const result = await authorized("/api/superadmin/connection-leads");
    if (!result.ok) {
      setConnectionError(result.message);
      return;
    }
    const rows = Array.isArray(result.payload.leads) ? result.payload.leads : null;
    if (!rows || rows.some((row) => !isConnectionLead(row))) {
      setConnectionError("Не удалось загрузить заявки на подключение");
      return;
    }
    setConnectionError("");
    setConnectionLeads(rows);
  }, []);

  useEffect(() => {
    connectionLeadsRef.current = connectionLeads;
    activationRequestsRef.current = activationRequests;
  }, [connectionLeads, activationRequests]);

  useEffect(() => {
    loadConnectionLeadsRef.current = loadConnectionLeads;
    loadActivationRequestsRef.current = loadActivationRequests;
  }, [loadConnectionLeads, loadActivationRequests]);

  useEffect(() => {
    scrollToInboxTargetRef.current = (elementId: string) => {
      let attempts = 0;
      const maxAttempts = 45;
      const tick = () => {
        const el = document.getElementById(elementId);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setHighlightTargetId(elementId);
          if (highlightClearRef.current !== null) {
            window.clearTimeout(highlightClearRef.current);
          }
          highlightClearRef.current = window.setTimeout(() => {
            setHighlightTargetId((current) => (current === elementId ? null : current));
            highlightClearRef.current = null;
          }, 2200);
          return;
        }
        attempts += 1;
        if (attempts < maxAttempts) {
          window.requestAnimationFrame(tick);
        }
      };
      window.requestAnimationFrame(tick);
    };
  }, []);

  const markLeadProcessed = async (lead: ConnectionLead) => {
    setConnectionNotice("");
    setProcessingLeadId(lead.id);
    const result = await authorized(`/api/superadmin/connection-leads/${lead.id}/process`, {
      method: "POST",
    });
    setProcessingLeadId(null);
    if (!result.ok) {
      setConnectionError(result.message);
      return;
    }
    setConnectionNotice("Заявка отмечена как обработанная");
    await loadConnectionLeads();
    refreshSuperadminInbox();
  };

  const load = async () => {
    const result = await authorized("/api/superadmin/businesses");
    if (!result.ok) {
      setLoadError(result.message);
      setBusinesses(null);
      return;
    }
    const rows = Array.isArray(result.payload.businesses) ? result.payload.businesses : null;
    if (!rows || rows.some((row) => !isBusiness(row))) {
      setLoadError("Не удалось загрузить заведения");
      setBusinesses(null);
      return;
    }
    setLoadError("");
    setBusinesses(rows);
    await Promise.all([loadActivationRequests(), loadConnectionLeads()]);
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      const result = await authorized("/api/superadmin/businesses");
      if (!active) return;
      if (!result.ok) {
        setLoadError(result.message);
        return;
      }
      const rows = Array.isArray(result.payload.businesses) ? result.payload.businesses : null;
      if (!rows || rows.some((row) => !isBusiness(row))) {
        setLoadError("Не удалось загрузить заведения");
        return;
      }
      setBusinesses(rows);

      const activation = await authorized("/api/superadmin/activation-requests");
      if (!active) return;
      if (!activation.ok) {
        setActivationError(activation.message);
        setActivationRequests(null);
        return;
      }
      const activationRows = Array.isArray(activation.payload.requests) ? activation.payload.requests : null;
      if (!activationRows || activationRows.some((row) => !isActivationRequest(row))) {
        setActivationError("Не удалось загрузить заявки на активацию");
        setActivationRequests(null);
        return;
      }
      setActivationError("");
      setActivationRequests(activationRows);

      const connections = await authorized("/api/superadmin/connection-leads");
      if (!active) return;
      if (!connections.ok) {
        setConnectionError(connections.message);
        setConnectionLeads(null);
        return;
      }
      const connectionRows = Array.isArray(connections.payload.leads) ? connections.payload.leads : null;
      if (!connectionRows || connectionRows.some((row) => !isConnectionLead(row))) {
        setConnectionError("Не удалось загрузить заявки на подключение");
        setConnectionLeads(null);
        return;
      }
      setConnectionError("");
      setConnectionLeads(connectionRows);
    })();
    return () => {
      active = false;
    };
  }, []);

  const createDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice("");
    setFormError("");
    setPending(true);
    const result = await authorized("/api/superadmin/businesses", {
      method: "POST",
      body: JSON.stringify({ name, slug, kind: siteKind }),
    });
    setPending(false);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setName("");
    setSlug("");
    setSiteKind("food");
    setNotice("Черновик создан");
    await load();
  };

  const removeForever = async (business: Business) => {
    if ((slugConfirm[business.id] ?? "") !== business.slug) {
      setActionError("Адрес страницы не совпадает");
      return;
    }
    const confirmed = window.confirm(
      `Удалить заведение «${business.name}» навсегда?\n\nБудут удалены меню, фотографии и связанные данные. Это действие нельзя отменить.`,
    );
    if (!confirmed) return;
    setActionError("");
    setAction({ id: business.id, kind: "delete" });
    const result = await authorized(`/api/superadmin/businesses/${business.id}/permanent`, {
      method: "POST",
      body: JSON.stringify({ slug: business.slug }),
    });
    setAction(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setSlugConfirm((current) => {
      const next = { ...current };
      delete next[business.id];
      return next;
    });
    await load();
  };

  const changeStatus = async (business: Business, status: "demo" | "active") => {
    const change = statusChange(business);
    if (!change || change.status !== status) return;
    if (!window.confirm(change.confirm)) return;
    setActionError("");
    setAction({ id: business.id, kind: "status" });
    const result = await authorized(`/api/superadmin/businesses/${business.id}/status`, {
      method: "POST",
      body: JSON.stringify({ status }),
    });
    setAction(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    await load();
  };

  const assignOwner = async (id: string, email: string, password: string) => {
    setActionError("");
    setAction({ id, kind: "owner" });
    const result = await authorized(`/api/superadmin/businesses/${id}/owner`, {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    setAction(null);
    if (!result.ok) return result.message;
    await load();
    return null;
  };

  const unlinkOwner = async (id: string) => {
    setActionError("");
    setAction({ id, kind: "owner" });
    const result = await authorized(`/api/superadmin/businesses/${id}/owner`, {
      method: "DELETE",
    });
    setAction(null);
    if (!result.ok) return result.message;
    await load();
    return null;
  };

  const confirmAndActivate = async (request: ActivationRequest) => {
    const venue = request.venueName || "заведение";
    const confirmed = window.confirm(
      `Оплата проверена?\n\n«${venue}» · ${request.planAmountRub.toLocaleString("ru-RU")} ₽ / ${request.planDurationMonths} мес.\nТелефон: ${request.contactPhone}\nАдрес: ${request.desiredSlug}\n\nПодтвердить оплату и активировать кабинет клиента?`,
    );
    if (!confirmed) return;

    setActivateError("");
    setActivateNotice("");
    setActivatingId(request.id);
    const result = await authorized(`/api/superadmin/activation-requests/${request.id}/activate`, {
      method: "POST",
      body: JSON.stringify({ paymentConfirmed: true }),
    });
    setActivatingId(null);
    if (!result.ok) {
      setActivateError(result.message);
      await loadActivationRequests();
      return;
    }

    const businessId =
      result.payload && typeof result.payload.businessId === "string" ? result.payload.businessId : "";
    const slugValue =
      result.payload && typeof result.payload.slug === "string" ? result.payload.slug : request.desiredSlug;
    const already =
      result.payload && typeof result.payload.alreadyActivated === "boolean"
        ? result.payload.alreadyActivated
        : false;
    setActivateNotice(
      already
        ? `Заявка уже была активирована ранее · /${slugValue}`
        : `Оплата подтверждена, заведение активировано · /${slugValue}${businessId ? ` · id ${businessId}` : ""}`,
    );
    await load();
    refreshSuperadminInbox();
  };

  useEffect(() => {
    const onFocus = (event: Event) => {
      const detail = (event as CustomEvent<SuperadminInboxFocusDetail>).detail;
      if (!detail?.kind || !detail.targetId) return;
      setOpenedId(null);
      setSection("requests");
      setRequestQuery("");

      const elementId =
        detail.kind === "connection_lead"
          ? `connection-lead-${detail.targetId}`
          : `activation-request-${detail.targetId}`;
      focusTargetRef.current = elementId;

      if (detail.kind === "connection_lead") {
        const alreadyLoaded = Boolean(
          connectionLeadsRef.current?.some(
            (lead) => lead.id === detail.targetId && lead.status === "new",
          ),
        );
        if (alreadyLoaded) {
          scrollToInboxTargetRef.current(elementId);
        } else {
          void loadConnectionLeadsRef.current().then(() => scrollToInboxTargetRef.current(elementId));
        }
        return;
      }

      const alreadyLoaded = Boolean(
        activationRequestsRef.current?.some(
          (request) =>
            request.id === detail.targetId && isActivationInboxStatus(request.status),
        ),
      );
      if (alreadyLoaded) {
        scrollToInboxTargetRef.current(elementId);
      } else {
        void loadActivationRequestsRef.current().then(() => scrollToInboxTargetRef.current(elementId));
      }
    };
    window.addEventListener(SUPERADMIN_INBOX_FOCUS_EVENT, onFocus);
    return () => {
      window.removeEventListener(SUPERADMIN_INBOX_FOCUS_EVENT, onFocus);
      if (highlightClearRef.current !== null) {
        window.clearTimeout(highlightClearRef.current);
      }
    };
  }, []);

  const openConnectionLeads = connectionLeads?.filter((lead) => lead.status === "new") ?? null;
  const openActivationRequests =
    activationRequests?.filter((request) => isActivationInboxStatus(request.status)) ?? null;

  const activeBusinesses = businesses?.filter((business) => !business.isArchived) ?? [];
  const archivedBusinesses = businesses?.filter((business) => business.isArchived) ?? [];
  const coveredBusinesses = activeBusinesses.filter((business) =>
    isSubscriptionPeriodActive(business.subscription),
  );
  const requestNeedle = requestQuery.trim().toLowerCase();
  const filteredConnectionLeads =
    openConnectionLeads?.filter((lead) => {
      if (!requestNeedle) return true;
      return (
        lead.offerTitle.toLowerCase().includes(requestNeedle) ||
        lead.contactPhone.toLowerCase().includes(requestNeedle) ||
        lead.sourceLabel.toLowerCase().includes(requestNeedle)
      );
    }) ?? null;
  const filteredActivationRequests =
    openActivationRequests?.filter((request) => {
      if (!requestNeedle) return true;
      return (
        request.venueName.toLowerCase().includes(requestNeedle) ||
        request.contactPhone.toLowerCase().includes(requestNeedle) ||
        request.desiredSlug.toLowerCase().includes(requestNeedle)
      );
    }) ?? null;

  const filterBusinesses = (rows: Business[], query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      (business) =>
        business.name.toLowerCase().includes(needle) ||
        business.slug.toLowerCase().includes(needle) ||
        (statusLabel[business.status] ?? business.status).toLowerCase().includes(needle),
    );
  };

  if (openedId) {
    return (
      <div className="min-w-0">
        <div
          className="sticky z-30 border-b border-line bg-background/95 backdrop-blur-md"
          style={{ top: "var(--sa-header-h, 3.5rem)" }}
        >
          <div className="mx-auto flex h-12 w-full max-w-7xl items-center gap-3 px-3 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setOpenedId(null)}
              className="panel-btn panel-btn-ghost h-9 px-3 text-sm"
            >
              ← К панели
            </button>
            <p className="truncate text-sm text-muted">Редактор заведения</p>
          </div>
        </div>
        <AdminPanel businessId={openedId} access="superadmin" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl min-w-0 px-3 pb-10 pt-3 sm:px-6 lg:px-8">
      <ConnectedVenuesStrip businesses={businesses} loading={businesses === null && !loadError} />

      <div className="mt-3 flex justify-center sm:mt-4">
        <button
          type="button"
          onClick={() => {
            setSection("create");
            window.setTimeout(() => {
              document.getElementById("superadmin-create")?.scrollIntoView({
                behavior: "smooth",
                block: "start",
              });
            }, 0);
          }}
          className="panel-btn panel-btn-primary h-11 w-full max-w-sm px-5 text-sm font-semibold sm:w-auto"
        >
          + Создать заведение
        </button>
      </div>

      <nav
        aria-label="Разделы админ-панели"
        className="sticky z-30 mt-4 border-b border-line bg-background/95 backdrop-blur-md"
        style={{ top: "var(--sa-header-h, 3.5rem)" }}
      >
        <div className="flex gap-1.5 overflow-x-auto overscroll-x-contain py-2.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {SECTIONS.map((item) => {
            const active = section === item.id;
            const badge =
              item.id === "requests"
                ? (openConnectionLeads?.length ?? 0) + (openActivationRequests?.length ?? 0)
                : item.id === "archive"
                  ? archivedBusinesses.length
                  : item.id === "venues"
                    ? activeBusinesses.length
                    : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-colors ${
                  active
                    ? "bg-foreground text-background"
                    : "border border-line bg-card text-muted hover:text-foreground"
                }`}
              >
                {item.label}
                {badge > 0 ? (
                  <span
                    className={`rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                      active ? "bg-background/20 text-background" : "bg-background text-muted"
                    }`}
                  >
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>

      <div className="pt-4">
      {actionError ? (
        <p className="mb-3 text-sm text-accent" role="alert">
          {actionError}
        </p>
      ) : null}
      {loadError ? (
        <p className="mb-3 text-sm text-accent" role="alert">
          {loadError}
        </p>
      ) : null}

      {section === "overview" ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <OverviewCard
            label="Активные заведения"
            value={String(activeBusinesses.length)}
            hint="Действующие площадки в списке"
            onClick={() => setSection("venues")}
          />
          <OverviewCard
            label="С активной подпиской"
            value={String(coveredBusinesses.length)}
            hint="Оплата или пробный период действует"
            onClick={() => setSection("venues")}
          />
          <OverviewCard
            label="Архив"
            value={String(archivedBusinesses.length)}
            hint="Без действующей подписки"
            onClick={() => setSection("archive")}
          />
          <OverviewCard
            label="Новые заявки"
            value={String(
              (openConnectionLeads?.length ?? 0) + (openActivationRequests?.length ?? 0),
            )}
            hint="Главная страница и активации демо"
            onClick={() => setSection("requests")}
          />
          <p className="text-xs leading-5 text-muted sm:col-span-2 xl:col-span-4">
            Уведомления — через колокольчик в шапке. Открытие списка не отмечает их обработанными.
          </p>
        </div>
      ) : null}

      {section === "venues" ? (
        <div className="grid gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted">
              {filterBusinesses(activeBusinesses, venueQuery).length} из {activeBusinesses.length}
            </p>
            <input
              value={venueQuery}
              onChange={(event) => setVenueQuery(event.target.value)}
              placeholder="Поиск: название или адрес…"
              className={`${fieldClass} w-full min-w-0 sm:max-w-sm`}
            />
          </div>
          {businesses === null ? (
            <div className="h-32 animate-pulse rounded-2xl bg-card" />
          ) : (
            <BusinessSection
              title="Действующие"
              compact
              businesses={filterBusinesses(activeBusinesses, venueQuery)}
              action={action}
              onOpen={setOpenedId}
              onStatus={(business, status) => void changeStatus(business, status)}
              onAssignOwner={assignOwner}
              onUnlinkOwner={unlinkOwner}
              onSubscriptionChanged={() => void load()}
            />
          )}
        </div>
      ) : null}

      {section === "archive" ? (
        <div className="grid gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-5 text-muted">
              Без действующей подписки. Удаление только вручную и необратимо.
            </p>
            <input
              value={archiveQuery}
              onChange={(event) => setArchiveQuery(event.target.value)}
              placeholder="Поиск в архиве…"
              className={`${fieldClass} w-full min-w-0 shrink-0 sm:max-w-sm`}
            />
          </div>
          {businesses === null ? (
            <div className="h-32 animate-pulse rounded-2xl bg-card" />
          ) : (
            <BusinessSection
              title="Архив"
              compact
              businesses={filterBusinesses(archivedBusinesses, archiveQuery)}
              action={action}
              slugConfirm={slugConfirm}
              onSlugConfirm={(id, value) => setSlugConfirm((current) => ({ ...current, [id]: value }))}
              onOpen={setOpenedId}
              onRemove={(business) => void removeForever(business)}
              onAssignOwner={assignOwner}
              onUnlinkOwner={unlinkOwner}
              onSubscriptionChanged={() => void load()}
            />
          )}
        </div>
      ) : null}

      {section === "requests" ? (
        <div className="grid gap-4">
          <input
            value={requestQuery}
            onChange={(event) => setRequestQuery(event.target.value)}
            placeholder="Поиск: телефон, название…"
            className={`${fieldClass} w-full min-w-0 sm:max-w-sm sm:justify-self-end`}
          />

          <section className="panel-card mt-0 p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-foreground">С главной страницы</h3>
              <button
                type="button"
                className="shrink-0 text-xs text-muted underline"
                onClick={() => void loadConnectionLeads()}
              >
                Обновить
              </button>
            </div>
            {connectionError ? (
              <p className="text-sm text-accent" role="alert">
                {connectionError}
              </p>
            ) : null}
            {connectionNotice ? (
              <p className="mb-2 text-sm text-muted" role="status">
                {connectionNotice}
              </p>
            ) : null}
            {connectionLeads === null && !connectionError ? (
              <div className="h-20 animate-pulse rounded-xl bg-background" />
            ) : null}
            {filteredConnectionLeads && filteredConnectionLeads.length === 0 ? (
              <p className="text-sm text-muted">Новых заявок с главной нет.</p>
            ) : null}
            {filteredConnectionLeads && filteredConnectionLeads.length > 0 ? (
              <div className="grid gap-3">
                {filteredConnectionLeads.map((lead) => (
                  <article
                    id={`connection-lead-${lead.id}`}
                    key={lead.id}
                    className={`rounded-xl border border-line bg-background/60 p-3.5 transition-[box-shadow] duration-300 sm:p-4 ${
                      highlightTargetId === `connection-lead-${lead.id}` ? "ring-2 ring-accent/70" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-semibold text-foreground">{lead.offerTitle}</p>
                        <p className="mt-1 text-xs leading-5 text-muted">
                          {lead.amountRub.toLocaleString("ru-RU")} ₽ · {lead.sourceLabel}
                        </p>
                        <p className="mt-2 break-all text-sm text-foreground">
                          <a href={`tel:${lead.contactPhone}`} className="text-accent">
                            {lead.contactPhone}
                          </a>
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          {new Date(lead.createdAt).toLocaleString("ru-RU")}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] text-muted">
                        Новая
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={processingLeadId !== null}
                      onClick={() => void markLeadProcessed(lead)}
                      className="panel-btn panel-btn-primary mt-3 h-10 w-full sm:w-auto"
                    >
                      {processingLeadId === lead.id ? "Сохраняем…" : "Отметить обработанной"}
                    </button>
                  </article>
                ))}
              </div>
            ) : null}
          </section>

          <section className="panel-card mt-0 p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-foreground">Активация демо</h3>
              <button
                type="button"
                className="shrink-0 text-xs text-muted underline"
                onClick={() => void loadActivationRequests()}
              >
                Обновить
              </button>
            </div>
            {activationError ? (
              <p className="text-sm text-accent" role="alert">
                {activationError}
              </p>
            ) : null}
            {activateError ? (
              <p className="text-sm text-accent" role="alert">
                {activateError}
              </p>
            ) : null}
            {activateNotice ? (
              <p className="mb-2 text-sm text-muted" role="status">
                {activateNotice}
              </p>
            ) : null}
            {activationRequests === null && !activationError ? (
              <div className="h-20 animate-pulse rounded-xl bg-background" />
            ) : null}
            {filteredActivationRequests && filteredActivationRequests.length === 0 ? (
              <p className="text-sm text-muted">Нет заявок, требующих внимания.</p>
            ) : null}
            {filteredActivationRequests && filteredActivationRequests.length > 0 ? (
              <div className="grid gap-3">
                {filteredActivationRequests.map((request) => (
                  <article
                    id={`activation-request-${request.id}`}
                    key={request.id}
                    className={`rounded-xl border border-line bg-background/60 p-3.5 transition-[box-shadow] duration-300 sm:p-4 ${
                      highlightTargetId === `activation-request-${request.id}`
                        ? "ring-2 ring-accent/70"
                        : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-semibold text-foreground">
                          {request.venueName || "Без названия"}
                        </p>
                        <p className="mt-1 break-all text-xs leading-5 text-muted">
                          {request.planAmountRub.toLocaleString("ru-RU")} ₽ · {request.planDurationMonths}{" "}
                          мес. · /{request.desiredSlug}
                        </p>
                        <p className="mt-2 break-all text-sm text-foreground">
                          <a href={`tel:${request.contactPhone}`} className="text-accent">
                            {request.contactPhone}
                          </a>
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          {new Date(request.createdAt).toLocaleString("ru-RU")}
                        </p>
                        {request.errorMessage ? (
                          <p className="mt-2 break-words text-xs text-accent">{request.errorMessage}</p>
                        ) : null}
                      </div>
                      <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] text-muted">
                        {activationStatusLabel[request.status] ?? request.status}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={activatingId !== null}
                      onClick={() => void confirmAndActivate(request)}
                      className="panel-btn panel-btn-primary mt-3 h-10 w-full sm:w-auto"
                    >
                      {activatingId === request.id
                        ? "Активируем…"
                        : request.status === "failed" || request.status === "processing"
                          ? "Повторить активацию"
                          : "Подтвердить оплату и активировать"}
                    </button>
                  </article>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {section === "messages" ? (
        businesses ? (
          <SuperadminMessagesPanel
            embedded
            businesses={activeBusinesses.map((business) => ({
              id: business.id,
              name: business.name,
              slug: business.slug,
            }))}
            authorized={authorized}
          />
        ) : (
          <div className="h-32 animate-pulse rounded-2xl bg-card" />
        )
      ) : null}

      {section === "create" ? (
        <section id="superadmin-create" className="panel-card mt-0 scroll-mt-28 p-4 sm:p-5">
          <p className="text-sm leading-5 text-muted">
            Создаётся черновик без владельца. Публичная страница при этом не открывается.
          </p>
          <form onSubmit={createDraft} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              <span className="text-muted">Название</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                className={`${fieldClass} w-full min-w-0`}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              <span className="text-muted">Адрес страницы</span>
              <input
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="nazvanie-zavedeniya"
                className={`${fieldClass} w-full min-w-0`}
              />
            </label>
            <label className="grid gap-1.5 text-sm sm:col-span-2">
              <span className="text-muted">Тип сайта</span>
              <select
                value={siteKind}
                onChange={(event) => setSiteKind(event.target.value as BusinessKind)}
                className={`${fieldClass} w-full min-w-0`}
              >
                {businessKindChoices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="sm:col-span-2">
              {formError ? (
                <p className="mb-2 text-sm text-accent" role="alert">
                  {formError}
                </p>
              ) : null}
              {notice ? <p className="mb-2 text-sm text-muted">{notice}</p> : null}
              <button
                type="submit"
                disabled={pending}
                className="panel-btn panel-btn-primary w-full sm:w-auto"
              >
                {pending ? "Создаём…" : "Создать заведение"}
              </button>
            </div>
          </form>
        </section>
      ) : null}
      </div>
    </div>
  );
}

function ConnectedVenuesStrip({
  businesses,
  loading,
}: {
  businesses: Business[] | null;
  loading: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  if (loading) {
    return <div className="h-24 animate-pulse rounded-2xl border border-line bg-card" />;
  }

  const rows = businesses ?? [];
  const visible = expanded ? rows : rows.slice(0, CONNECTED_STRIP_PREVIEW);
  const hiddenCount = Math.max(0, rows.length - CONNECTED_STRIP_PREVIEW);

  return (
    <section className="rounded-2xl border border-line bg-card p-3.5 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Подключённые заведения</h2>
        <p className="text-xs tabular-nums text-muted">Всего: {rows.length}</p>
      </div>

      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Пока нет подключённых заведений.</p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {visible.map((business) => {
            const location = business.address?.trim() || "";
            const badge = connectedVenueBadge(business);
            const trialActive = isActiveTrialSubscription(business);
            return (
              <li
                key={business.id}
                className={`grid gap-1 rounded-xl border px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-3 ${
                  trialActive
                    ? "border-[#ef4444]/35 bg-[#ef4444]/[0.07]"
                    : "border-line bg-background/60"
                }`}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{business.name}</p>
                  {location ? (
                    <p className="mt-0.5 break-words text-xs leading-5 text-muted">{location}</p>
                  ) : (
                    <p className="mt-0.5 truncate text-xs text-muted">/{business.slug}</p>
                  )}
                </div>
                <span
                  className={`w-fit shrink-0 rounded-full border px-2.5 py-1 text-[11px] ${
                    badge.tone === "trial"
                      ? "border-[#ef4444]/45 bg-[#ef4444]/15 text-[#ef4444]"
                      : badge.tone === "accent"
                        ? "border-accent/40 bg-accent/10 text-accent"
                        : "border-line text-muted"
                  }`}
                >
                  {badge.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {hiddenCount > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-3 inline-flex min-h-9 items-center gap-1 text-sm text-accent"
        >
          {expanded ? "Свернуть список" : `Показать все (${rows.length})`}
          <ChevronDown className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      ) : null}
    </section>
  );
}

function isActiveTrialSubscription(business: Business): boolean {
  const sub = business.subscription;
  if (!sub || business.isArchived) return false;
  return (
    sub.planCode === "trial_14" &&
    sub.status === "active" &&
    sub.daysRemaining > 0 &&
    isSubscriptionPeriodActive(sub)
  );
}

function connectedVenueBadge(business: Business): {
  label: string;
  tone: "muted" | "accent" | "trial";
} {
  if (business.isArchived) {
    return { label: "Архив", tone: "muted" };
  }
  if (isActiveTrialSubscription(business)) {
    const days = business.subscription?.daysRemaining;
    return {
      label: typeof days === "number" ? `Пробный период · ${days} дн.` : "Пробный период",
      tone: "trial",
    };
  }
  if (isSubscriptionPeriodActive(business.subscription)) {
    const days = business.subscription?.daysRemaining;
    const base = business.subscription?.statusLabel?.trim() || "Активна";
    return {
      label: typeof days === "number" ? `${base} · ${days} дн.` : base,
      tone: "accent",
    };
  }
  if (business.subscription?.statusLabel) {
    return { label: business.subscription.statusLabel, tone: "muted" };
  }
  return { label: "Без подписки", tone: "muted" };
}

function OverviewCard({
  label,
  value,
  hint,
  onClick,
}: {
  label: string;
  value: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="panel-card mt-0 grid gap-1.5 p-4 text-left transition-colors hover:border-accent/40 sm:p-5"
    >
      <p className="text-[11px] font-medium tracking-wide text-muted uppercase">{label}</p>
      <p className="text-2xl font-extrabold tracking-tight tabular-nums text-foreground">{value}</p>
      <p className="text-xs leading-5 text-muted">{hint}</p>
    </button>
  );
}

type BusinessSheetKind = "subscription" | "owner" | "delete";

async function authorized(path: string, init?: RequestInit) {
  let token = "";
  try {
    const supabase = getSupabase();
    const { data: userData, error } = await supabase.auth.getUser();
    if (error || !userData.user) {
      return { ok: false as const, message: "Сессия не подтверждена. Войдите снова." };
    }
    const { data: sessionData } = await supabase.auth.getSession();
    token = sessionData.session?.access_token ?? "";
  } catch {
    return { ok: false as const, message: "Не удалось проверить доступ. Обновите страницу." };
  }
  if (!token) return { ok: false as const, message: "Сессия не подтверждена. Войдите снова." };

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      cache: "no-store",
    });
  } catch {
    return { ok: false as const, message: "Не удалось связаться с сервером. Попробуйте снова." };
  }

  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean;
    status?: string;
    message?: string;
    businesses?: unknown;
    business?: unknown;
    requests?: unknown;
    leads?: unknown;
    businessId?: unknown;
    slug?: unknown;
    subscriptionId?: unknown;
    alreadyActivated?: unknown;
    requestId?: unknown;
    alreadyProcessed?: unknown;
  } | null;
  const activating =
    init?.method === "POST" && path.includes("/activation-requests/") && path.endsWith("/activate");
  if (!response.ok || !payload || (activating && payload.ok !== true)) {
    const creating = init?.method === "POST" && path === "/api/superadmin/businesses";
    const loadingActivation = path === "/api/superadmin/activation-requests";
    const loadingConnections = path === "/api/superadmin/connection-leads";
    const processingLead =
      init?.method === "POST" && path.includes("/connection-leads/") && path.endsWith("/process");
    return {
      ok: false as const,
      message:
        payload?.message ||
        (creating
          ? "Не удалось создать заведение"
          : activating
            ? "Не удалось активировать заявку"
            : processingLead
              ? "Не удалось отметить заявку"
              : loadingActivation
                ? failureMessage(payload?.status, "activation")
                : loadingConnections
                  ? failureMessage(payload?.status, "connections")
                  : failureMessage(payload?.status, "businesses")),
    };
  }
  return { ok: true as const, payload };
}

function failureMessage(
  status: string | undefined,
  kind: "businesses" | "activation" | "connections" = "businesses",
) {
  if (status === "anonymous") return "Сессия не подтверждена. Войдите снова.";
  if (status === "forbidden") return "Доступ запрещён";
  if (kind === "activation") return "Не удалось загрузить заявки на активацию";
  if (kind === "connections") return "Не удалось загрузить заявки на подключение";
  return "Не удалось загрузить заведения";
}

function statusChange(business: Business): { status: "demo" | "active"; label: string; confirm: string } | null {
  if (business.isBlocked || business.isArchived) return null;
  if (business.status === "draft") {
    return {
      status: "demo",
      label: "В демо",
      confirm: `Перевести «${business.name}» в демо? Страница станет публичной, меню сохранится, заказы кассиру отправляться не будут.`,
    };
  }
  if (business.status === "demo") {
    return {
      status: "active",
      label: "Сделать рабочим",
      confirm: `Перевести «${business.name}» в рабочие? Заказы смогут отправляться через Telegram и MAX.`,
    };
  }
  if (business.status === "active") {
    return {
      status: "demo",
      label: "Вернуть в демо",
      confirm: `Вернуть «${business.name}» в демо? Публичная страница останется, заказы отключатся.`,
    };
  }
  return null;
}

function isBusiness(value: unknown): value is Business {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<Business>;
  return (
    typeof row.id === "string" &&
    typeof row.name === "string" &&
    typeof row.slug === "string" &&
    typeof row.status === "string" &&
    typeof row.hasOwner === "boolean" &&
    typeof row.isBlocked === "boolean" &&
    typeof row.isArchived === "boolean"
  );
}

function isConnectionLead(value: unknown): value is ConnectionLead {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ConnectionLead>;
  return (
    typeof row.id === "string" &&
    typeof row.contactPhone === "string" &&
    typeof row.offerCode === "string" &&
    typeof row.offerTitle === "string" &&
    typeof row.amountRub === "number" &&
    typeof row.sourceLabel === "string" &&
    typeof row.status === "string" &&
    typeof row.createdAt === "string" &&
    typeof row.updatedAt === "string" &&
    (row.processedAt === null || typeof row.processedAt === "string")
  );
}

function isActivationRequest(value: unknown): value is ActivationRequest {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ActivationRequest>;
  return (
    typeof row.id === "string" &&
    typeof row.userId === "string" &&
    typeof row.planCode === "string" &&
    typeof row.planAmountRub === "number" &&
    typeof row.planDurationMonths === "number" &&
    typeof row.desiredSlug === "string" &&
    typeof row.contactPhone === "string" &&
    typeof row.venueName === "string" &&
    typeof row.status === "string" &&
    typeof row.errorMessage === "string" &&
    typeof row.createdAt === "string" &&
    (row.preferredContact === null ||
      row.preferredContact === undefined ||
      typeof row.preferredContact === "string") &&
    (row.mediaStatus === undefined ||
      row.mediaStatus === "pending" ||
      row.mediaStatus === "ready" ||
      row.mediaStatus === "failed") &&
    (row.businessId === null || row.businessId === undefined || typeof row.businessId === "string")
  );
}

function CollapsiblePanelCard({
  title,
  children,
  eyebrow = false,
}: {
  title: string;
  children: ReactNode;
  eyebrow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel-card panel-card-flush mt-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="panel-collapse-trigger"
      >
        <span className={eyebrow ? "panel-eyebrow" : "panel-section-title"}>{title}</span>
        <ChevronDown
          className={`size-5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open ? <div className="panel-collapse-body">{children}</div> : null}
    </section>
  );
}

function BusinessSection({
  title,
  compact = false,
  businesses,
  action,
  slugConfirm,
  onSlugConfirm,
  onOpen,
  onArchive,
  onRestore,
  onRemove,
  onStatus,
  onAssignOwner,
  onUnlinkOwner,
  onSubscriptionChanged,
}: {
  title: string;
  compact?: boolean;
  businesses: Business[];
  action: { id: string; kind: "archive" | "delete" | "owner" | "status" } | null;
  slugConfirm?: Record<string, string>;
  onSlugConfirm?: (id: string, value: string) => void;
  onOpen: (id: string) => void;
  onArchive?: (id: string) => void;
  onRestore?: (id: string) => void;
  onRemove?: (business: Business) => void;
  onStatus?: (business: Business, status: "demo" | "active") => void;
  onAssignOwner?: (id: string, email: string, password: string) => Promise<string | null>;
  onUnlinkOwner?: (id: string) => Promise<string | null>;
  onSubscriptionChanged?: () => void;
}) {
  const list =
    businesses.length === 0 ? (
      <p className="rounded-2xl border border-line bg-card px-4 py-6 text-sm text-muted">Пока пусто</p>
    ) : (
      <ul className="overflow-hidden rounded-2xl border border-line bg-card">
        {businesses.map((business) => (
          <BusinessCard
            key={business.id}
            business={business}
            compact={compact}
            action={action}
            typedSlug={slugConfirm?.[business.id] ?? ""}
            onSlugConfirm={onSlugConfirm}
            onOpen={onOpen}
            onArchive={onArchive}
            onRestore={onRestore}
            onRemove={onRemove}
            onStatus={onStatus}
            onAssignOwner={onAssignOwner}
            onUnlinkOwner={onUnlinkOwner}
            onSubscriptionChanged={onSubscriptionChanged}
          />
        ))}
      </ul>
    );

  if (compact) {
    return <div className="grid gap-2">{list}</div>;
  }

  return (
    <CollapsiblePanelCard title={title} eyebrow>
      {list}
    </CollapsiblePanelCard>
  );
}

function BusinessCard({
  business,
  compact = false,
  action,
  typedSlug,
  onSlugConfirm,
  onOpen,
  onArchive,
  onRestore,
  onRemove,
  onStatus,
  onAssignOwner,
  onUnlinkOwner,
  onSubscriptionChanged,
}: {
  business: Business;
  compact?: boolean;
  action: { id: string; kind: "archive" | "delete" | "owner" | "status" } | null;
  typedSlug: string;
  onSlugConfirm?: (id: string, value: string) => void;
  onOpen: (id: string) => void;
  onArchive?: (id: string) => void;
  onRestore?: (id: string) => void;
  onRemove?: (business: Business) => void;
  onStatus?: (business: Business, status: "demo" | "active") => void;
  onAssignOwner?: (id: string, email: string, password: string) => Promise<string | null>;
  onUnlinkOwner?: (id: string) => Promise<string | null>;
  onSubscriptionChanged?: () => void;
}) {
  const [note, setNote] = useState("");
  const [noteTone, setNoteTone] = useState<"muted" | "accent">("muted");
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheet, setSheet] = useState<BusinessSheetKind | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const busy = action?.id === business.id;
  const archiving = busy && action?.kind === "archive";
  const deleting = busy && action?.kind === "delete";
  const savingStatus = busy && action?.kind === "status";
  const statusTarget = statusChange(business);
  const published = isPublic(business);
  const trialActive = isActiveTrialSubscription(business);

  const showNote = (message: string, tone: "muted" | "accent") => {
    setNoteTone(tone);
    setNote(message);
  };

  const openSite = () => {
    if (!published) {
      showNote(
        business.status === "draft"
          ? "Публичная страница скрыта. Сначала переведите заведение в демо."
          : "Публичная страница скрыта, пока заведение заблокировано или находится в архиве.",
        "accent",
      );
      return;
    }
    window.open(publicUrl(business.slug), "_blank", "noopener,noreferrer");
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl(business.slug));
      showNote("Ссылка скопирована", "muted");
    } catch {
      showNote("Не удалось скопировать ссылку", "accent");
    }
  };

  const closeMenu = () => {
    setMenuOpen(false);
  };

  useLayoutEffect(() => {
    if (!menuOpen) return;

    const placeMenu = () => {
      const button = menuButtonRef.current;
      const menuEl = menuPanelRef.current;
      if (!button || !menuEl) return;
      const rect = button.getBoundingClientRect();
      const menuHeight = menuEl.offsetHeight || 280;
      const spaceBelow = window.innerHeight - rect.bottom - BUSINESS_MENU_GAP_PX;
      const spaceAbove = rect.top - BUSINESS_MENU_GAP_PX;
      const openUpward = spaceBelow < menuHeight && spaceAbove > spaceBelow;

      const width = Math.min(
        BUSINESS_MENU_WIDTH_PX,
        Math.max(160, window.innerWidth - BUSINESS_MENU_VIEWPORT_PAD * 2),
      );
      let left = rect.right - width;
      left = Math.max(
        BUSINESS_MENU_VIEWPORT_PAD,
        Math.min(left, window.innerWidth - width - BUSINESS_MENU_VIEWPORT_PAD),
      );

      const top = openUpward
        ? Math.max(BUSINESS_MENU_VIEWPORT_PAD, rect.top - BUSINESS_MENU_GAP_PX - menuHeight)
        : Math.min(
            rect.bottom + BUSINESS_MENU_GAP_PX,
            window.innerHeight - BUSINESS_MENU_VIEWPORT_PAD - Math.min(menuHeight, window.innerHeight * 0.7),
          );

      menuEl.style.top = `${top}px`;
      menuEl.style.left = `${left}px`;
      menuEl.style.width = `${width}px`;
      menuEl.style.maxHeight = `${Math.min(menuHeight + 40, window.innerHeight - BUSINESS_MENU_VIEWPORT_PAD * 2)}px`;
      menuEl.style.visibility = "visible";
    };

    placeMenu();
    const raf = window.requestAnimationFrame(placeMenu);
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuButtonRef.current?.contains(target)) return;
      if (menuPanelRef.current?.contains(target)) return;
      closeMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const run = (next: () => void) => {
    closeMenu();
    next();
  };

  const menuPortal =
    menuOpen && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuPanelRef}
            role="menu"
            aria-label={`Действия: ${business.name}`}
            className="fixed z-[60] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-card p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.45)]"
            style={{
              top: 0,
              left: 0,
              width: BUSINESS_MENU_WIDTH_PX,
              visibility: "hidden",
            }}
          >
            <MenuItem onClick={() => run(() => onOpen(business.id))}>Открыть</MenuItem>
            {business.hasOwner ? (
              <MenuItem onClick={() => run(() => onOpen(business.id))}>Кабинет владельца</MenuItem>
            ) : null}
            <MenuItem onClick={() => run(openSite)}>Открыть сайт</MenuItem>
            <MenuItem onClick={() => run(() => void copyLink())}>Копировать ссылку</MenuItem>
            <MenuItem onClick={() => run(() => setSheet("subscription"))}>Подписка и срок</MenuItem>
            {onStatus && statusTarget ? (
              <MenuItem disabled={busy} onClick={() => run(() => onStatus(business, statusTarget.status))}>
                {savingStatus ? "Сохраняем…" : statusTarget.label}
              </MenuItem>
            ) : null}
            {onArchive ? (
              <MenuItem disabled={busy} onClick={() => run(() => onArchive(business.id))}>
                {archiving ? "Сохраняем…" : "В архив"}
              </MenuItem>
            ) : null}
            {onRestore ? (
              <MenuItem disabled={busy} onClick={() => run(() => onRestore(business.id))}>
                {archiving ? "Сохраняем…" : "Восстановить"}
              </MenuItem>
            ) : null}
            {!business.hasOwner && onAssignOwner ? (
              <MenuItem onClick={() => run(() => setSheet("owner"))}>Назначить владельца</MenuItem>
            ) : null}
            {business.hasOwner && onUnlinkOwner ? (
              <MenuItem
                disabled={busy}
                onClick={() =>
                  run(() => {
                    void (async () => {
                      const confirmed = window.confirm(
                        `Отвязать владельца от «${business.name}»?\n\nАккаунт в Auth не будет удалён. Меню, фото и настройки заведения сохранятся. После этого можно назначить другого владельца.`,
                      );
                      if (!confirmed) return;
                      const message = await onUnlinkOwner(business.id);
                      if (message) {
                        showNote(message, "accent");
                        return;
                      }
                      showNote("Владелец отвязан", "muted");
                      setSheet("owner");
                    })();
                  })
                }
              >
                Отвязать владельца
              </MenuItem>
            ) : null}
            {onRemove && onSlugConfirm ? (
              <MenuItem onClick={() => run(() => setSheet("delete"))}>Удалить навсегда</MenuItem>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <li
      className={`border-b last:border-b-0 ${
        trialActive ? "border-[#ef4444]/25 bg-[#ef4444]/[0.05]" : "border-line"
      }`}
    >
      <div className={`flex items-start gap-2 px-3 ${compact ? "py-3" : "py-3.5"} sm:px-4`}>
        <button
          type="button"
          onClick={() => onOpen(business.id)}
          className="min-w-0 flex-1 rounded-lg p-1 text-left hover:bg-background/60"
        >
          <h3 className="truncate text-sm font-semibold text-foreground sm:text-[15px]">{business.name}</h3>
          <p className="mt-0.5 truncate text-xs text-muted">/{business.slug}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">
              {statusLabel[business.status] ?? business.status}
            </span>
            {business.isBlocked ? (
              <span className="rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[11px] text-accent">
                Заблокировано
              </span>
            ) : null}
            {!business.hasOwner ? (
              <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">
                Без владельца
              </span>
            ) : null}
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] ${
                trialActive
                  ? "border-[#ef4444]/45 bg-[#ef4444]/15 text-[#ef4444]"
                  : "border-line text-muted"
              }`}
            >
              {business.subscription
                ? trialActive
                  ? `Пробный период · ${business.subscription.daysRemaining} дн.`
                  : `${business.subscription.statusLabel} · ${business.subscription.daysRemaining} дн.`
                : "Без подписки"}
            </span>
          </div>
        </button>
        <div className="shrink-0 pt-0.5">
          <button
            ref={menuButtonRef}
            type="button"
            aria-label={`Действия: ${business.name}`}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex size-10 items-center justify-center rounded-full text-foreground hover:bg-background"
          >
            <MoreHorizontal className="size-5" aria-hidden="true" />
          </button>
          {menuPortal}
        </div>
      </div>
      {business.isBlocked && !business.isArchived ? (
        <p className="px-4 pb-3 text-sm leading-5 text-accent">
          Заблокированное заведение нельзя активировать.
        </p>
      ) : null}
      {note ? (
        <p
          className={`px-4 pb-3 text-sm leading-5 ${noteTone === "accent" ? "text-accent" : "text-muted"}`}
          role="status"
        >
          {note}
        </p>
      ) : null}
      {sheet ? (
        <BusinessDetailSheet
          business={business}
          kind={sheet}
          busy={busy}
          deleting={deleting}
          typedSlug={typedSlug}
          onSlugConfirm={onSlugConfirm}
          onClose={() => setSheet(null)}
          onRemove={onRemove}
          onAssignOwner={onAssignOwner}
          onSubscriptionChanged={onSubscriptionChanged}
        />
      ) : null}
    </li>
  );
}

function BusinessDetailSheet({
  business,
  kind,
  busy,
  deleting,
  typedSlug,
  onSlugConfirm,
  onClose,
  onRemove,
  onAssignOwner,
  onSubscriptionChanged,
}: {
  business: Business;
  kind: BusinessSheetKind;
  busy: boolean;
  deleting: boolean;
  typedSlug: string;
  onSlugConfirm?: (id: string, value: string) => void;
  onClose: () => void;
  onRemove?: (business: Business) => void;
  onAssignOwner?: (id: string, email: string, password: string) => Promise<string | null>;
  onSubscriptionChanged?: () => void;
}) {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const title =
    kind === "subscription"
      ? "Подписка и срок"
      : kind === "owner"
        ? "Назначить владельца"
        : "Удалить заведение";

  return createPortal(
    <div className="fixed inset-0 z-[65] flex items-end justify-center sm:items-stretch sm:justify-end">
      <button
        type="button"
        aria-label="Закрыть"
        className="absolute inset-0 bg-black/50"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-[1] flex max-h-[min(92dvh,40rem)] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-card shadow-[0_16px_40px_rgba(0,0,0,0.45)] sm:max-h-none sm:h-full sm:max-w-md sm:rounded-none sm:border-y-0 sm:border-r-0"
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{title}</p>
            <p className="mt-1 truncate text-xs text-muted">
              {business.name} · /{business.slug}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="panel-btn panel-btn-ghost h-9 shrink-0 px-3 text-sm"
          >
            Закрыть
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          {kind === "subscription" ? (
            <SuperadminSubscriptionPanel
              businessId={business.id}
              businessName={business.name}
              initial={business.subscription ?? null}
              authorized={authorized}
              onChanged={onSubscriptionChanged}
              forceOpen
            />
          ) : null}
          {kind === "owner" && onAssignOwner ? (
            <OwnerAssignForm
              busy={busy}
              onCancel={onClose}
              onSubmit={(email, password) => onAssignOwner(business.id, email, password)}
            />
          ) : null}
          {kind === "delete" && onRemove && onSlugConfirm ? (
            <div className="grid gap-4">
              <p className="text-sm leading-6 text-foreground">
                Удаление заведения <span className="font-semibold">«{business.name}»</span> (
                {`/${business.slug}`}). Действие необратимо.
              </p>
              <label className="grid gap-1.5 text-sm">
                <span className="text-muted">Введите адрес страницы для подтверждения</span>
                <input
                  value={typedSlug}
                  onChange={(event) => onSlugConfirm(business.id, event.target.value)}
                  autoCapitalize="none"
                  spellCheck={false}
                  className={`${fieldClass} w-full min-w-0`}
                />
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  disabled={busy || typedSlug !== business.slug}
                  onClick={() => onRemove(business)}
                  className="panel-btn panel-btn-danger h-11 w-full sm:w-auto"
                >
                  {deleting ? "Удаляем…" : "Удалить навсегда"}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="panel-btn panel-btn-ghost h-11 w-full sm:w-auto"
                >
                  Отмена
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function MenuItem({
  children,
  disabled,
  onClick,
}: {
  children: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="block w-full rounded-xl px-3 py-2.5 text-left text-sm text-foreground hover:bg-background disabled:opacity-60"
    >
      {children}
    </button>
  );
}

function isPublic(business: Business) {
  return (business.status === "demo" || business.status === "active") && !business.isBlocked && !business.isArchived;
}

function publicUrl(slug: string) {
  return `${window.location.origin}/m/${slug}/`;
}

function OwnerAssignForm({
  busy,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  onSubmit: (email: string, password: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const close = () => {
    setEmail("");
    setPassword("");
    setError("");
    onCancel();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const message = await onSubmit(email, password);
    if (message) {
      setError(message);
      return;
    }
    close();
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1.5 text-sm">
        <span className="text-muted">Email владельца</span>
        <input
          type="email"
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className={`${fieldClass} w-full min-w-0`}
        />
      </label>
      <label className="grid gap-1.5 text-sm">
        <span className="text-muted">Пароль</span>
        <input
          type="password"
          autoComplete="off"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className={`${fieldClass} w-full min-w-0`}
        />
      </label>
      {error ? (
        <p className="text-sm text-accent sm:col-span-2" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row">
        <button type="submit" disabled={busy} className="panel-btn panel-btn-primary w-full sm:w-auto">
          {busy ? "Назначаем…" : "Назначить владельца"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={close}
          className="panel-btn panel-btn-ghost h-11 w-full sm:w-auto"
        >
          Отмена
        </button>
      </div>
    </form>
  );
}

const fieldClass = "panel-field";
