import { revalidatePublicVenueByBusinessId } from "@/lib/public-menu-cache";
import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";
import { isBusinessId, saveSuperadminPhoto } from "@/lib/superadmin-editor";
import { syncVenueTelegramBotProfileForBusiness } from "@/lib/venue-telegram-bot-profile";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);
  const { id } = await context.params;
  if (!isBusinessId(id)) return Response.json({ ok: false, message: "Не удалось загрузить фотографию." }, { status: 404 });

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return Response.json({ ok: false, message: "Не удалось загрузить фотографию." }, { status: 400 });
  }
  const kind = form?.get("kind");
  const result = await saveSuperadminPhoto(access.supabase, id, kind, form?.get("productId"), file);
  if (result.ok) {
    await revalidatePublicVenueByBusinessId(access.supabase, id);
    if (kind === "pwa-icon") await syncVenueTelegramBotProfileForBusiness(id);
  }
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
