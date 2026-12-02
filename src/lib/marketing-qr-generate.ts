import QRCode from "qrcode";
import type { MarketingQrAssets } from "@/lib/marketing-qr";

/** Heavy `qrcode` dependency — import only when generating QR assets. */
export async function generateMarketingQr(url: string): Promise<MarketingQrAssets> {
  const target = url.trim();
  if (!target) throw new Error("empty_url");

  const [png, svg] = await Promise.all([
    QRCode.toDataURL(target, {
      errorCorrectionLevel: "H",
      margin: 2,
      width: 640,
      color: { dark: "#111111", light: "#ffffff" },
    }),
    QRCode.toString(target, {
      type: "svg",
      errorCorrectionLevel: "H",
      margin: 2,
      color: { dark: "#111111", light: "#ffffff" },
    }),
  ]);

  return { url: target, png, svg };
}
