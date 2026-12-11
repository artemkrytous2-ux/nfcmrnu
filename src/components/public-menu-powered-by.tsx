/** Compact footer credit for public guest menus only. */
export function PublicMenuPoweredBy() {
  return (
    <footer className="relative mt-8 w-full px-2 py-6 sm:py-7">
      <a
        href="https://nfcmenu.pro"
        target="_blank"
        rel="noopener noreferrer"
        className="absolute top-[calc(50%-0.35rem)] left-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-center text-[11px] leading-4 tracking-[0.01em] text-muted/80 hover:text-muted"
      >
        Работает на <span className="underline underline-offset-[3px]">NFCMENU</span>
      </a>
      {/* Keeps footer height with the absolute-centered label. */}
      <span className="invisible block text-center text-[11px] leading-4" aria-hidden="true">
        Работает на NFCMENU
      </span>
    </footer>
  );
}
