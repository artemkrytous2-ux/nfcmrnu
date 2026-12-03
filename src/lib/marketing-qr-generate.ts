import QRCode from "qrcode";
import type { MarketingQrAssets } from "@/lib/marketing-qr";

/** Heavy `qrcode` dependency — import only when generating QR assets. */
export async function generateMarketingQr(
  url: string,
  options?: {
    width?: number;
    /** Quiet-zone modules around the QR (qrcode `margin`). Default 2. */
    margin?: number;
    dark?: string;
    light?: string;
  },
): Promise<MarketingQrAssets> {
  const target = url.trim();
  if (!target) throw new Error("empty_url");
  const width = options?.width && options.width > 0 ? Math.round(options.width) : 640;
  const margin = options?.margin != null && options.margin >= 0 ? options.margin : 2;
  const dark = options?.dark ?? "#111111";
  const light = options?.light ?? "#ffffff";

  const [png, svg] = await Promise.all([
    QRCode.toDataURL(target, {
      errorCorrectionLevel: "H",
      margin,
      width,
      color: { dark, light },
    }),
    QRCode.toString(target, {
      type: "svg",
      errorCorrectionLevel: "H",
      margin,
      color: { dark, light },
    }),
  ]);

  return { url: target, png, svg };
}
