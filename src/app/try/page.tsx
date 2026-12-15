import type { Metadata } from "next";
import { TryGate } from "@/components/try-gate";
import { SiteShell } from "@/components/site-shell";

export const metadata: Metadata = {
  title: "Попробовать бесплатно — NFCMENU",
  description:
    "Зарегистрируйте настоящее заведение NFCMENU и получите полный доступ на 14 дней бесплатно.",
};

export default function TryPage() {
  return (
    <div className="home panel min-h-dvh">
      <SiteShell bare>
        <TryGate />
      </SiteShell>
    </div>
  );
}
