import type { ReactNode } from "react";
import Link from "next/link";

export function AuthFrame({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col px-4 py-10 sm:px-8 sm:py-16">
      <Link href="/" className="text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
        NFCMENU
      </Link>
      <h1 className="panel-h1 mt-8">{title}</h1>
      <div className="mt-6">{children}</div>
    </div>
  );
}

export const authFieldClass = "panel-field";

export const authPrimaryButton = "panel-btn panel-btn-primary w-full";

export const authSecondaryLink = "panel-btn panel-btn-ghost w-full";