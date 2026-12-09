import { BeautyBooking } from "@/components/beauty/beauty-booking";
import { BeautyContacts } from "@/components/beauty/beauty-contacts";
import { BeautyHero } from "@/components/beauty/beauty-hero";
import { BeautyServices } from "@/components/beauty/beauty-services";
import type { MenuState } from "@/lib/menu";

export function BeautySite({ menu }: { menu: MenuState }) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-8 sm:py-8">
      <BeautyHero
        name={menu.venue.name}
        description={menu.venue.description}
        banner={menu.venue.banner}
      />
      <BeautyServices categories={menu.categories} services={menu.dishes} />
      <BeautyContacts venue={menu.venue} />
      <BeautyBooking venue={menu.venue} />
      <p className="mt-8 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] text-center">
        <a
          href="https://nfcmenu.pro"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] leading-4 tracking-[0.01em] text-muted/80 underline-offset-2 hover:text-muted hover:underline"
        >
          Работает на NFCMENU
        </a>
      </p>
    </div>
  );
}
