import type { Metadata } from "next";
import { KassaInviteActivate } from "@/components/kassa-invite-activate";
import { isCashierInviteRawToken } from "@/lib/cashier-auth";

type PageProps = {
  params: Promise<{ token: string }>;
};

/** Invite URLs are unique per token; no shared instant shell. */
export const instant = false;

export const metadata: Metadata = {
  title: "Активация кассы — NFCMENU",
  description: "Активация аккаунта кассира NFCMENU «КАССА».",
  applicationName: "NFCMENU КАССА",
  manifest: "/kassa/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "КАССА",
    statusBarStyle: "black",
  },
  robots: { index: false, follow: false },
};

export default async function KassaInvitePage({ params }: PageProps) {
  const { token } = await params;

  if (!isCashierInviteRawToken(token)) {
    return (
      <main className="min-h-full bg-background text-foreground">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col px-4 py-10 sm:px-8 sm:py-16">
          <p className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">NFCMENU</p>
          <h1 className="panel-h1 mt-8">Приглашение недоступно</h1>
          <p className="panel-danger-text mt-6 text-[15px] leading-6" role="alert">
            Ссылка приглашения недействительна
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-full bg-background text-foreground">
      <KassaInviteActivate token={token} />
    </main>
  );
}
