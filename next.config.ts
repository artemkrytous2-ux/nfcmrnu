import type { NextConfig } from "next";

const SUPABASE_PROJECT_HOST = "yktqtxmhkgsrjfzhnsei.supabase.co";
const SITE_HOST = "nfcmenu.pro";

const nextConfig: NextConfig = {
  /* config options here */
  skipTrailingSlashRedirect: true,
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    // Guest dish/banner URLs are content-addressed (unique Storage paths on replace),
    // so a long optimizer TTL is safe and avoids re-processing on Timeweb.
    minimumCacheTTL: 31_536_000,
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      {
        protocol: "https",
        hostname: SUPABASE_PROJECT_HOST,
        pathname: "/storage/v1/object/public/**",
      },
      {
        protocol: "https",
        hostname: SITE_HOST,
        pathname: "/sb/storage/v1/object/public/**",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
      {
        source: "/kassa-sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
      {
        source: "/offline.html",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
      {
        source: "/kassa-offline.html",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/sb/:path*",
        destination: `https://${SUPABASE_PROJECT_HOST}/:path*`,
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
