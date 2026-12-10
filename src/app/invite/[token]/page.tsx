import { redirect } from "next/navigation";

type PageProps = {
  params: Promise<{ token: string }>;
};

/** Legacy path → /kassa/invite/[token]. Blocking OK (unique token URL). */
export const instant = false;

export default async function LegacyKassaInviteRedirect({ params }: PageProps) {
  const { token } = await params;
  redirect(`/kassa/invite/${encodeURIComponent(token)}`);
}
