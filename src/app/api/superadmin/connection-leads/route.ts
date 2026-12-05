import { requireSuperadmin, superadminDenied } from "@/lib/superadmin-server";

type LeadRow = {
  id: string;
  contact_phone: string;
  offer_code: string;
  offer_title: string;
  amount_rub: number;
  source_label: string;
  status: string;
  created_at: string;
  updated_at: string;
  processed_at: string | null;
};

export async function GET(request: Request) {
  const access = await requireSuperadmin(request);
  if (!access.ok) return superadminDenied(access);

  const { data, error } = await access.supabase
    .from("homepage_connection_leads")
    .select(
      "id, contact_phone, offer_code, offer_title, amount_rub, source_label, status, created_at, updated_at, processed_at",
    )
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    return Response.json(
      {
        ok: false,
        status: "unavailable",
        message: tableMissingMessage(error.message),
      },
      { status: 503 },
    );
  }

  const rows = Array.isArray(data) ? (data as LeadRow[]) : [];
  const sorted = [...rows].sort((a, b) => {
    if (a.status !== b.status) {
      if (a.status === "new") return -1;
      if (b.status === "new") return 1;
    }
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });

  return Response.json({
    ok: true,
    leads: sorted.map(toAdminLead),
  });
}

function toAdminLead(row: LeadRow) {
  return {
    id: row.id,
    contactPhone: row.contact_phone,
    offerCode: row.offer_code,
    offerTitle: row.offer_title,
    amountRub: row.amount_rub,
    sourceLabel: row.source_label,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    processedAt: row.processed_at,
  };
}

function tableMissingMessage(message: string) {
  const text = message.toLowerCase();
  if (
    text.includes("homepage_connection_leads") ||
    text.includes("does not exist") ||
    text.includes("schema cache")
  ) {
    return "Таблица заявок ещё не подключена. Примените supabase/safe-migrations/71-homepage-connection-leads.sql.";
  }
  return "Не удалось загрузить заявки на подключение";
}
