"use client";

import { useMemo, useState, type KeyboardEvent } from "react";
import { DishPhoto } from "@/components/dish-photo";
import { AddDishButton, OrderCart } from "@/components/order-cart";
import { formatPrice, type Dish, type MenuState } from "@/lib/menu";
import { venuePhoneHref } from "@/lib/order";
import { menuPhotoUrl } from "@/lib/photos";
import { PublicMenuPoweredBy } from "@/components/public-menu-powered-by";
import { useCart } from "@/lib/use-cart";

/** First-row cards (2 cols × 2) on a phone — high priority, rest stay lazy. */
const PRIORITY_DISH_COUNT = 4;

/** Public demo venue on the marketing site — guest bot for «Попробовать в Telegram». */
const DEMO_MENU_SLUG = "nfcmenu-demo";
const DEMO_TELEGRAM_BOT_URL = "https://t.me/testo_tomato_bot";

export function MenuBoard({
  menu,
  ready,
  cartScope,
  showPoweredBy = false,
  allowOrders = true,
  surface = "site",
}: {
  menu: MenuState | null;
  ready: boolean;
  cartScope: string;
  /** Public guest menu only — never enable in demo/admin previews. */
  showPoweredBy?: boolean;
  allowOrders?: boolean;
  surface?: "site" | "telegram";
}) {
  const cart = useCart(cartScope);
  const [categoryId, setCategoryId] = useState("");
  /** Categories the guest already opened — stay mounted (hidden) so photos are not remounted. */
  const [visitedCategoryIds, setVisitedCategoryIds] = useState<string[]>([]);
  /** At most one expanded dish card in the active menu grid. */
  const [expandedDishId, setExpandedDishId] = useState<string | null>(null);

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
    setExpandedDishId(null);
    setVisitedCategoryIds((current) => (current.includes(id) ? current : [...current, id]));
  };

  const toggleDishExpanded = (dishId: string) => {
    setExpandedDishId((current) => (current === dishId ? null : dishId));
  };

  /** Ignore a stale expand id if it is not in the visible category (e.g. after menu reload). */
  const activeExpandedDishId = useMemo(() => {
    if (!expandedDishId || !resolvedCategoryId) return null;
    const dishes = dishesByCategory.get(resolvedCategoryId) ?? [];
    return dishes.some((dish) => dish.id === expandedDishId) ? expandedDishId : null;
  }, [expandedDishId, resolvedCategoryId, dishesByCategory]);

  const ordersEnabled = allowOrders && menu?.venue.orderEnabled !== false;
  const callHref =
    menu?.venue.callButtonEnabled === true ? venuePhoneHref(menu.venue.orderPhone) : "";
  const showCall = Boolean(callHref);

  // Bottom gap: keep safe-area only. Fixed cart clearance comes from scrolling into
  // OrderCart below the menu — a large permanent pb-* left empty space under the footer
  // once the floating bar hides over #order.
  return (
    <div className="mx-auto w-full max-w-[440px] px-4 pt-5 pb-[max(1rem,env(safe-area-inset-bottom,0px))]">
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

          {surface === "site" && cartScope === DEMO_MENU_SLUG ? (
            <a
              href={DEMO_TELEGRAM_BOT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex h-11 items-center justify-center rounded-full border border-line bg-background px-4 text-sm font-semibold text-foreground"
            >
              Попробовать в Telegram
            </a>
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
                  className="grid grid-cols-2 items-start gap-3"
                  hidden={!isActive}
                  aria-hidden={!isActive}
                  role="tabpanel"
                >
                  {categoryDishes.map((dish) => (
                    <DishCard
                      key={dish.id}
                      dish={dish}
                      expanded={activeExpandedDishId === dish.id}
                      ordersEnabled={ordersEnabled}
                      priority={priorityDishIds.has(dish.id)}
                      quantity={cart.quantities[dish.id] ?? 0}
                      onToggle={() => toggleDishExpanded(dish.id)}
                      onAdd={() => cart.add(dish.id)}
                      onQuantity={(quantity) => cart.setQuantity(dish.id, quantity)}
                    />
                  ))}
                </ul>
              );
            })}
          </div>
        )}
      </section>

      {ready && menu && ordersEnabled ? (
        <OrderCart
          slug={slugFromCartScope(cartScope)}
          dishes={menu.dishes}
          venue={menu.venue}
          quantities={cart.quantities}
          onQuantity={cart.setQuantity}
          onClear={cart.clear}
          callHref={showCall ? callHref : ""}
          surface={surface}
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

      {showPoweredBy ? <PublicMenuPoweredBy /> : null}
    </div>
  );
}

function slugFromCartScope(cartScope: string) {
  return cartScope.startsWith("tg:") ? cartScope.slice(3) : cartScope;
}

function DishCard({
  dish,
  expanded,
  ordersEnabled,
  priority,
  quantity,
  onToggle,
  onAdd,
  onQuantity,
}: {
  dish: Dish;
  expanded: boolean;
  ordersEnabled: boolean;
  priority: boolean;
  quantity: number;
  onToggle: () => void;
  onAdd: () => void;
  onQuantity: (quantity: number) => void;
}) {
  const description = dish.description.trim();
  const canExpand = description.length > 0;

  const onExpandClick = () => {
    if (!canExpand) return;
    onToggle();
  };

  const onExpandKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!canExpand) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onToggle();
    }
  };

  return (
    <li className="min-w-0">
      <article
        className={`flex h-full flex-col rounded-[22px] bg-card p-2 transition-shadow duration-300 ${
          expanded ? "ring-1 ring-line/80" : ""
        }`}
      >
        {/*
          Expand control is ONLY photo + title + description.
          Cart controls stay outside so we never nest <button> inside role="button"
          (that broke hit-testing / click activation in local guest menu).
        */}
        <div
          role={canExpand ? "button" : undefined}
          tabIndex={canExpand ? 0 : undefined}
          aria-expanded={canExpand ? expanded : undefined}
          aria-label={
            canExpand
              ? expanded
                ? `${dish.name}, скрыть описание`
                : `${dish.name}, показать полное описание`
              : undefined
          }
          className={`min-w-0 outline-none ${
            canExpand ? "cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/50" : ""
          }`}
          onClick={onExpandClick}
          onKeyDown={onExpandKeyDown}
        >
          {/* pointer-events-none: clicks hit this control, not Next/Image internals */}
          <div className={canExpand ? "pointer-events-none" : undefined}>
            <DishPhoto
              src={menuPhotoUrl(dish.image)}
              alt={dish.name}
              className="aspect-[1.05/1] rounded-[16px]"
              sizes="(max-width: 440px) 50vw, 210px"
              priority={priority}
            />
          </div>
          <div className="px-1.5 pt-3">
            <h3 className="text-[13px] leading-[1.15] font-extrabold tracking-[0.01em] uppercase">
              {dish.name}
            </h3>
            {canExpand ? (
              <div
                className={`mt-1.5 grid transition-[grid-template-rows] duration-300 ease-out ${
                  expanded ? "grid-rows-[1fr]" : "grid-rows-[auto]"
                }`}
              >
                <div className="min-h-0 overflow-hidden">
                  <p
                    className={`text-[12px] leading-4 text-muted transition-[max-height] duration-300 ease-out ${
                      expanded
                        ? "max-h-[min(40rem,70vh)] whitespace-pre-wrap break-words"
                        : "line-clamp-3 max-h-12"
                    }`}
                  >
                    {description}
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-auto flex items-center justify-between gap-2 px-1.5 pt-3 pb-1.5">
          <div className="min-w-0">
            <p className="text-[15px] font-semibold">{formatPrice(dish.price)}</p>
            {dish.weight?.trim() ? (
              <p className="mt-0.5 text-[11px] leading-tight text-muted">{dish.weight.trim()}</p>
            ) : null}
          </div>
          {ordersEnabled ? (
            <AddDishButton
              quantity={quantity}
              onAdd={onAdd}
              onChange={onQuantity}
              appearance="plus"
            />
          ) : null}
        </div>
      </article>
    </li>
  );
}
