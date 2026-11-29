const manifest = {
  id: "/admin/",
  name: "NFCMENU — Кабинет",
  short_name: "NFCMENU",
  description: "Личный кабинет владельца заведения NFCMENU.",
  start_url: "/admin/",
  scope: "/admin/",
  display: "standalone",
  background_color: "#070807",
  theme_color: "#070807",
  icons: [
    {
      src: "/icons/icon-192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icons/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icons/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ],
} as const;

export function GET() {
  return Response.json(manifest, {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
