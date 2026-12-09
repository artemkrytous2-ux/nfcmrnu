import { NextResponse, type NextRequest } from "next/server";
import { isKassaHostname } from "@/lib/kassa-host";

const venueHome = /^\/m\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;

export function middleware(request: NextRequest) {
  const host = request.headers.get("host") ?? "";
  const { pathname } = request.nextUrl;

  if (isKassaHostname(host)) {
    if (pathname === "/" || pathname === "") {
      const url = request.nextUrl.clone();
      url.pathname = "/kassa";
      return NextResponse.rewrite(url);
    }
    if (pathname === "/manifest.webmanifest") {
      const url = request.nextUrl.clone();
      url.pathname = "/kassa/manifest.webmanifest";
      return NextResponse.rewrite(url);
    }
  }

  if (!venueHome.test(pathname)) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = pathname.slice(0, -1);
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/", "/manifest.webmanifest", "/m/:path*"],
};
