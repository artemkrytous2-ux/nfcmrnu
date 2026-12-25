import { after } from "next/server";
import {
  availableActionsForStatus,
  isKassaOrderAction,
  requireKassaCashierRequest,
  runKassaOrderAction,
} from "@/lib/kassa-orders-server";
import { notifyGuestOrderReady } from "@/lib/guest-order-push";
import { logGuestPush, shortId } from "@/lib/guest-push-log";
import { notifyVenueTelegramGuestOrderReady } from "@/lib/venue-telegram-order-ready";

type RouteContext = {
  params: Promise<{ orderId: string }>;
};

/**
 * POST /api/kassa/orders/[orderId]/actions
 * Body: { action: "accept" | "mark_ready" | "mark_issued" }
 * Calls Auth-RPC (migration 76). Status conflict → 409 + current orderStatus.
 * mark_ready → guest Web Push (same notifyGuestOrderReady as Telegram «Готов»).
 */
export async function POST(request: Request, context: RouteContext) {
  const access = await requireKassaCashierRequest(request);
  if (!access.ok) return access.response;

  const { orderId } = await context.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, status: "bad_request", message: "Некорректный запрос" },
      { status: 400 },
    );
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const action = record?.action;
  if (!isKassaOrderAction(action)) {
    return Response.json(
      {
        ok: false,
        status: "bad_request",
        message: "Допустимы только accept, mark_ready, mark_issued",
      },
      { status: 400 },
    );
  }

  // Ignore any client business_id — authority is assert only.
  void record?.business_id;
  void record?.businessId;

  const result = await runKassaOrderAction({
    supabase: access.supabase,
    businessId: access.context.businessId,
    orderId: orderId ?? "",
    action,
  });

  if (!result.ok) {
    const payload: Record<string, unknown> = {
      ok: false,
      status:
        result.status === 404
          ? "not_found"
          : result.status === 409
            ? "conflict"
            : result.status === 403
              ? "disabled"
              : result.status === 401
                ? "forbidden"
                : "error",
      message: result.message,
    };
    if (result.orderStatus) {
      payload.orderStatus = result.orderStatus;
      payload.availableActions = availableActionsForStatus(result.orderStatus);
    }
    return Response.json(payload, { status: result.status });
  }

  // Guest ready push: only on mark_ready when order is done. Fire-and-forget so
  // push failures never block the cashier UI. Replay is safe (per-device ready_notified_at).
  // Each orderId is notified independently — no debounce across orders.
  if (action === "mark_ready" && result.orderStatus === "done") {
    logGuestPush("kassa.ready_trigger", {
      orderId: shortId(result.orderId),
      replay: result.replay,
    });
    void notifyGuestOrderReady(result.orderId).catch((error) => {
      logGuestPush(
        "kassa.ready_notify_failed",
        { orderId: shortId(result.orderId), replay: result.replay },
        error,
      );
    });
    after(() => {
      void notifyVenueTelegramGuestOrderReady(result.orderId).catch(() => {
        // Telegram гостю не должен влиять на ответ кассиру.
      });
    });
  }

  return Response.json({
    ok: true,
    replay: result.replay,
    action: result.action,
    orderId: result.orderId,
    orderStatus: result.orderStatus,
    availableActions: result.availableActions,
  });
}
