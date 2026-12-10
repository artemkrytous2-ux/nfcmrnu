import type { Metadata, Viewport } from "next";
import { SiteShell } from "@/components/site-shell";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#070807",
};

export const metadata: Metadata = {
  title: {
    default: "КАССА — NFCMENU",
    template: "%s — NFCMENU КАССА",
  },
  description: "Приложение кассира NFCMENU «КАССА».",
  applicationName: "NFCMENU КАССА",
  manifest: "/kassa/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "КАССА",
    statusBarStyle: "black",
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/icon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

/** Same shell as /admin: `home panel` + SiteShell bare → OwnerGate chrome. */
export default function KassaLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="home panel min-h-dvh">
      <SiteShell bare>{children}</SiteShell>
    </div>
  );
}
