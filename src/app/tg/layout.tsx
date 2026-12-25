import Script from "next/script";
import { TelegramMiniAppBoot } from "@/components/telegram-mini-app-boot";

export default function TelegramMiniAppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
      <TelegramMiniAppBoot />
      {children}
    </>
  );
}
