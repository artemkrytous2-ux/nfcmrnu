import type { Metadata, Viewport } from "next";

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
    default: "Кабинет — NFCMENU",
    template: "%s — NFCMENU",
  },
  description: "Кабинет владельца: блюда, цены, фотографии и категории меню.",
  applicationName: "NFCMENU — Кабинет",
  manifest: "/admin/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "NFCMENU",
    statusBarStyle: "black",
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/icon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <div className="panel-admin">{children}</div>;
}
