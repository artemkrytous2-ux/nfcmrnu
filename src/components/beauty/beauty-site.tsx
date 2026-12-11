import { BeautyBooking } from "@/components/beauty/beauty-booking";
import { BeautyContacts } from "@/components/beauty/beauty-contacts";
import { BeautyHero } from "@/components/beauty/beauty-hero";
import { BeautyServices } from "@/components/beauty/beauty-services";
import { PublicMenuPoweredBy } from "@/components/public-menu-powered-by";
import type { MenuState } from "@/lib/menu";

export function BeautySite({ menu }: { menu: MenuState }) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom,0px))] sm:px-8 sm:pt-8">
      <BeautyHero
        name={menu.venue.name}
        description={menu.venue.description}
        banner={menu.venue.banner}
      />
      <BeautyServices categories={menu.categories} services={menu.dishes} />
      <BeautyContacts venue={menu.venue} />
      <BeautyBooking venue={menu.venue} />
      <PublicMenuPoweredBy />
    </div>
  );
}
