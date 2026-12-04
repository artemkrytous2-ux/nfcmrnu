"use client";

import { useMemo, useState } from "react";
import { DishPhoto } from "@/components/dish-photo";
import { AddDishButton, OrderCart } from "@/components/order-cart";
import { formatPrice, type Dish, type MenuState } from "@/lib/menu";
import { venuePhoneHref } from "@/lib/order";
import { menuPhotoUrl } from "@/lib/photos";
import { useCart } from "@/lib/use-cart";

/** First-row cards (2 cols × 2) on a phone — high priority, rest stay lazy. */
const PRIORITY_DISH_COUNT = 4;

export function MenuBoard({
  menu,
  ready,
  cartScope,
}: {
  menu: MenuState | null;
  ready: boolean;
  cartScope: string;
}) {
  const cart = useCart(cartScope);
  const [categoryId, setCategoryId] = useState("");
  /** Categories the guest already opened — stay mounted (hidden) so photos are not remounted. */
  const [visitedCategoryIds, setVisitedCategoryIds] = useState<string[]>([]);

  const visibleDishes = useMemo(
    () => menu?.dishes.filter((dish) => dish.visible) ?? [],
    [menu],
  );

  const categories = useMemo(() => {
    if (!menu) return [];
    return menu.categories.filter((category) =>
      visibleDishes.some((dish) => dish.categoryId === category.id),
    );
  }, [menu, visibleDishes]);

  const dishesByCategory = useMemo(() => {
    const map = new Map<string, Dish[]>();
    for (const category of categories) {
      map.set(
        category.id,
        visibleDishes.filter((dish) => dish.categoryId === category.id),
      );
    }
    return map;
  }, [categories, visibleDishes]);

  const resolvedCategoryId = categories.some((category) => category.id === categoryId)
    ? categoryId
    : (categories[0]?.id ?? "");

  /** Active category is always treated as visited so its cards mount once and stay mounted. */
  const mountedCategoryIds = useMemo(() => {
    const ids = new Set(visitedCategoryIds);
    if (resolvedCategoryId) ids.add(resolvedCategoryId);
    return ids;
  }, [visitedCategoryIds, resolvedCategoryId]);

  /** Stable set: first N dishes of the initial category only (first paint / LCP helpers). */
  const priorityDishIds = useMemo(() => {
    const firstCategoryId = categories[0]?.id;
    if (!firstCategoryId) return new Set<string>();
    const dishes = dishesByCategory.get(firstCategoryId) ?? [];
    return new Set(dishes.slice(0, PRIORITY_DISH_COUNT).map((dish) => dish.id));
  }, [categories, dishesByCategory]);

  const selectCategory = (id: string) => {
    setCategoryId(id);
    setVisitedCategoryIds((current) => (current.includes(id) ? current : [...current, id]));
  };

  const ordersEnabled = menu?.venue.orderEnabled !== false;
  const callHref =
    menu?.venue.callButtonEnabled === true ? venuePhoneHref(menu.venue.orderPhone) : "";
  const showCall = Boolean(callHref);

  return (
    <div className={`mx-auto w-full max-w-[440px] px-4 pt-5 ${ordersEnabled ? "pb-28" : "pb-10"}`}>
      {ready && menu ? (
        <>
          <header className="flex items-start justify-between gap-4">
            <p className="text-[15px] leading-5 font-extrabold tracking-[0.04em] uppercase">
              {menu.venue.name}
            </p>
            <a
              href={`tel:${menu.venue.phone.replace(/[^\d+]/g, "")}`}
              className="shrink-0 pt-0.5 text-[13px] text-foreground/90"
            >
              {menu.venue.phone}
            </a>
          </header>

          {menu.venue.banner ? (
            <DishPhoto
              src={menuPhotoUrl(menu.venue.banner)}
              alt={`Баннер ${menu.venue.name}`}
              className="mt-5 aspect-[16/7] rounded-[22px]"
              priority
              sizes="(max-width: 440px) 100vw, 440px"
            />
          ) : (
            <div className="menu-banner menu-banner-line mt-5 rounded-[22px] border border-dashed px-5 py-9 text-center">
              <p className="text-[28px] leading-none font-extrabold tracking-[0.04em] uppercase">
                Ваш баннер
              </p>
              <p className="mt-3 text-[13px] text-muted">(если у вас его нет, мы изготовим сами)</p>
            </div>
          )}

          {menu.venue.description.trim() ? (
            <h1 className="mt-7 text-[28px] leading-[1.05] font-extrabold tracking-[-0.03em]">
              {menu.venue.description.trim()}
            </h1>
          ) : null}
          {menu.venue.subDescription.trim() ? (
            <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-6 text-muted">
              {menu.venue.subDescription.trimEnd()}
            </p>
          ) : null}
          {ordersEnabled ? (
            <p className="mt-4 text-[15px] leading-6 text-muted">
              Собери заказ здесь — кассир получит его в Telegram или MAX.
            </p>
          ) : null}
        </>
      ) : (
        <div className="space-y-3">
          <div className="h-6 w-40 animate-pulse rounded-full bg-card" />
          <div className="h-36 animate-pulse rounded-[22px] bg-card" />
        </div>
      )}

      <section id="menu" className="scroll-mt-4 mt-10">
        <h2 className="text-[26px] leading-none font-extrabold tracking-[-0.03em] uppercase">Меню</h2>
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Категории меню">
          {categories.map((category) => {
            const selected = category.id === resolvedCategoryId;
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => selectCategory(category.id)}
                className={`h-10 shrink-0 rounded-full px-4 text-sm font-medium ${
                  selected ? "bg-accent menu-on-accent" : "menu-chip text-foreground"
                }`}
              >
                {category.name}
              </button>
            );
          })}
        </div>

        {!ready ? (
          <div className="mt-4 grid grid-cols-2 gap-3">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="h-56 animate-pulse rounded-[22px] bg-card" />
            ))}
          </div>
        ) : categories.length === 0 ? (
          <div className="mt-4 rounded-[22px] bg-card px-5 py-10 text-center">
            <p className="text-lg font-semibold">Меню пока пустое</p>
            <p className="mt-2 text-sm leading-6 text-muted">
              В этой категории нет блюд для гостей. Их можно включить в кабинете.
            </p>
          </div>
        ) : (
          <div className="mt-4">
            {categories.map((category) => {
              if (!mountedCategoryIds.has(category.id)) return null;
              const categoryDishes = dishesByCategory.get(category.id) ?? [];
              const isActive = category.id === resolvedCategoryId;
              if (categoryDishes.length === 0) {
                return (
                  <div
                    key={category.id}
                    className="rounded-[22px] bg-card px-5 py-10 text-center"
                    hidden={!isActive}
                    aria-hidden={!isActive}
                    role="tabpanel"
                  >
                    <p className="text-lg font-semibold">Меню пока пустое</p>
                    <p className="mt-2 text-sm leading-6 text-muted">
                      В этой категории нет блюд для гостей. Их можно включить в кабинете.
                    </p>
                  </div>
                );
              }
              return (
                <ul
                  key={category.id}
                  className="grid grid-cols-2 gap-3"
                  hidden={!isActive}
                  aria-hidden={!isActive}
                  role="tabpanel"
                >
                  {categoryDishes.map((dish) => (
                    <li key={dish.id} className="flex flex-col rounded-[22px] bg-card p-2">
                      <DishPhoto
                        src={menuPhotoUrl(dish.image)}
                        alt={dish.name}
                        className="aspect-[1.05/1] rounded-[16px]"
                        sizes="(max-width: 440px) 50vw, 210px"
                        priority={priorityDishIds.has(dish.id)}
                      />
                      <div className="flex flex-1 flex-col px-1.5 pt-3 pb-1.5">
                        <h3 className="text-[13px] leading-[1.15] font-extrabold tracking-[0.01em] uppercase">
                          {dish.name}
                        </h3>
                        {dish.description ? (
                          <p className="mt-1.5 line-clamp-3 text-[12px] leading-4 text-muted">
                            {dish.description}
                          </p>
                        ) : null}
                        <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                          <p className="text-[15px] font-semibold">{formatPrice(dish.price)}</p>
                          {ordersEnabled ? (
                            <AddDishButton
                              quantity={cart.quantities[dish.id] ?? 0}
                              onAdd={() => cart.add(dish.id)}
                              onChange={(quantity) => cart.setQuantity(dish.id, quantity)}
                              appearance="plus"
                            />
                          ) : null}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              );
            })}
          </div>
        )}
      </section>

      {ready && menu && ordersEnabled ? (
        <OrderCart
          slug={cartScope}
          dishes={menu.dishes}
          venue={menu.venue}
          quantities={cart.quantities}
          onQuantity={cart.setQuantity}
          onClear={cart.clear}
          callHref={showCall ? callHref : ""}
        />
      ) : null}

      {ready && menu && !ordersEnabled && showCall ? (
        <div className="mt-10">
          <a
            href={callHref}
            className="menu-on-accent flex h-14 w-full items-center justify-center rounded-full bg-accent text-[17px] font-semibold"
          >
            Позвонить
          </a>
        </div>
      ) : null}
    </div>
  );
}
