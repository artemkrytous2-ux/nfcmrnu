import type { Metadata } from "next";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import {
  Bell,
  LayoutDashboard,
  ListChecks,
  ListOrdered,
  Megaphone,
  MonitorSmartphone,
  Percent,
  QrCode,
  Settings2,
  ShoppingBag,
  Smartphone,
  Zap,
} from "lucide-react";
import { HomePurchaseButton, HomePurchaseLeadsProvider } from "@/components/home-purchase-leads";
import { MONTH_PLAN_BENEFITS } from "@/lib/activation-plans";

/** Homepage-only gift line for the 6-month tariff card (marketing copy). */
const SIX_MONTH_HOME_GIFTS = ["Собственный домен в подарок"] as const;

export const metadata: Metadata = {
  title: "NFCMENU — приём и обработка заказов в одном сервисе",
  description:
    "Собственный сайт и приложение для клиентов, кабинет владельца, приложение кассира, приём заказов, трекер статуса и уведомления — в одном сервисе.",
};

const restaurantExample = {
  key: "cafe-restaurant",
  title: "Кафе и рестораны",
  text: "Реальное меню с категориями, фотографиями и ценами. Откройте пример, чтобы оформить заказ в клиентском интерфейсе.",
  href: "/m/nfcmenu-demo",
} as const;

/** Infrastructure advantages — only features verified in product code. */
const advantages: {
  key: string;
  title: string;
  text: string;
  icon: LucideIcon;
}[] = [
  {
    key: "site-app",
    title: "Собственный сайт и приложение для клиентов",
    text: "Гости открывают вашу страницу в браузере или по желанию сохраняют её на экран телефона с вашей иконкой и названием.",
    icon: MonitorSmartphone,
  },
  {
    key: "owner-cabinet",
    title: "Личный кабинет владельца",
    text: "Управляете меню, заказами, оплатой, уведомлениями и оформлением из одной панели — с телефона или компьютера.",
    icon: LayoutDashboard,
  },
  {
    key: "cashier-app",
    title: "Приложение кассира без VPN",
    text: "Отдельное рабочее приложение для сотрудников работает в России без VPN и показывает новые заказы в удобном интерфейсе.",
    icon: Smartphone,
  },
  {
    key: "order-tracker",
    title: "Трекер заказа для клиента",
    text: "Гость видит актуальный статус своего заказа онлайн и не звонит, чтобы узнать, готов ли он.",
    icon: ListChecks,
  },
  {
    key: "guest-push",
    title: "Push-уведомления клиентам",
    text: "Когда заказ готов, клиент получает уведомление на телефон — меньше очередей у стойки и звонков.",
    icon: Zap,
  },
  {
    key: "guest-campaigns",
    title: "PUSH-рассылки и возвращение клиентов",
    text: "Отправляйте клиентам уведомления об акциях, скидках и специальных предложениях. Напоминайте о своём заведении, стимулируйте повторные заказы и увеличивайте продажи без дополнительных затрат на рекламу.",
    icon: Megaphone,
  },
  {
    key: "staff-alerts",
    title: "Уведомления о новых заказах персоналу",
    text: "Новые заказы сразу приходят в Telegram и в приложение кассира — команда не пропускает обращения.",
    icon: Bell,
  },
  {
    key: "fast-edit",
    title: "Меню и цены правятся за секунды",
    text: "Меняете позиции, фото, цены и стоп-лист сами — без дизайнера и перепечатки бумажного меню.",
    icon: Settings2,
  },
  {
    key: "online-orders",
    title: "Онлайн-приём заказов без звонков",
    text: "Клиент оформляет заказ с телефона сам: состав, контакты и способ оплаты уже в системе.",
    icon: ShoppingBag,
  },
  {
    key: "order-flow",
    title: "Управление заказами и статусами",
    text: "Принимаете, отмечаете готовность и выдачу в кассе — статусы синхронизируются с трекером гостя.",
    icon: ListOrdered,
  },
  {
    key: "brand-zero",
    title: "Брендирование и 0% комиссии с заказов",
    text: "Темы оформления, своя иконка приложения и готовые QR-макеты — выручка остаётся у вас, без комиссии агрегаторов.",
    icon: Percent,
  },
];

const howItWorks = [
  {
    step: "1",
    title: "Заполняете каталог",
    text: "Регистрируетесь и добавляете позиции, фото и цены в личном кабинете.",
    icon: ListOrdered,
  },
  {
    step: "2",
    title: "Делитесь ссылкой или QR-кодом",
    text: "Размещаете ссылку в соцсетях и на картах или ставите QR-код на стойке.",
    icon: QrCode,
  },
  {
    step: "3",
    title: "Принимаете заказы",
    text: "Клиенты оформляют заказы, сохраняют приложение на экран и заказывают снова.",
    icon: ShoppingBag,
  },
];

export default function Home() {
  return (
    <HomePurchaseLeadsProvider>
      <div id="top" className="home flex min-h-full flex-1 flex-col bg-background text-foreground">
        <header className="sticky top-0 z-20 border-b border-line bg-background/90 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-3 sm:px-8">
            <Link href="/" className="shrink-0 text-[15px] font-extrabold tracking-[0.04em] text-accent uppercase">
              NFCMENU
            </Link>
            <div className="flex shrink-0 items-center gap-2">
              <Link href="/admin" className="home-btn-sm home-btn-ghost">
                Войти
              </Link>
              <a href="#tariffs" className="home-cta home-btn-sm">
                Подключить
              </a>
            </div>
          </div>
        </header>

        <main>
          <section>
            <div className="home-shell">
              <h1 className="home-h1">Своё приложение, прямые заказы и больше повторных продаж</h1>
              <p className="home-lead">
                Принимайте заказы напрямую без комиссии NFCMENU, управляйте ими через приложение кассира и возвращайте
                клиентов с помощью PUSH-рассылок об акциях и специальных предложениях. Всё в одном сервисе под вашим
                брендом.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <Link href="/try" className="home-cta home-btn">
                  Попробовать бесплатно — 14 дней
                </Link>
                <a href="#tariffs" className="home-btn home-btn-ghost">
                  Выбрать тариф
                </a>
              </div>
            </div>
          </section>

          <section id="examples" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Пример</h2>
              <article className="home-section-gap home-card max-w-xl">
                <h3 className="home-h3">{restaurantExample.title}</h3>
                <p className="home-body mt-3">{restaurantExample.text}</p>
                <Link href={restaurantExample.href} className="home-btn home-btn-ghost mt-6">
                  Открыть пример
                </Link>
              </article>
            </div>
          </section>

          <section id="advantages" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Цифровая инфраструктура вашего бизнеса</h2>
              <p className="home-lead mt-4 max-w-3xl">
                Не просто QR-меню — готовый контур: сайт для клиентов, кабинет владельца, приложение кассира, заказы и
                уведомления.
              </p>
              <ul className="home-section-gap home-grid-2">
                {advantages.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.key} className="home-card">
                      <div className="flex items-start gap-4">
                        <span className="home-icon home-icon-muted">
                          <Icon className="size-5" aria-hidden="true" strokeWidth={1.75} />
                        </span>
                        <div className="min-w-0">
                          <h3 className="home-card-title">{item.title}</h3>
                          <p className="home-body mt-3">{item.text}</p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>

          <section id="how" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Как это работает</h2>
              <ol className="home-section-gap home-grid-3">
                {howItWorks.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.step} className="home-card flex flex-col">
                      <div className="flex items-center justify-between gap-3">
                        <span className="home-step">{item.step}</span>
                        <span className="home-icon">
                          <Icon className="size-5" aria-hidden="true" strokeWidth={1.75} />
                        </span>
                      </div>
                      <h3 className="home-card-title mt-6">{item.title}</h3>
                      <p className="home-body mt-3">{item.text}</p>
                    </li>
                  );
                })}
              </ol>
            </div>
          </section>

          <section id="why" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Давайте спросим у ИИ, сколько стоит сделать подобный сайт</h2>

              <div className="home-section-gap grid gap-4 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)] lg:items-stretch lg:gap-4">
                <figure className="home-card mx-auto w-full max-w-[520px] overflow-hidden p-0 lg:mx-0 lg:max-w-none">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/home/ai-site-cost-dialog.png"
                    alt="Диалог с ИИ: создание сайта-витрины от 15 000 до 250 000 ₽, ежемесячная поддержка от 1 000 до 15 000 ₽"
                    className="block h-auto w-full max-w-full"
                    loading="lazy"
                    decoding="async"
                  />
                </figure>

                <div className="flex min-h-0 flex-col gap-4 lg:h-full">
                  <div className="home-card flex flex-1 flex-col">
                    <h3 className="home-h3">А после создания сайта придётся платить каждый месяц:</h3>
                    <ul className="mt-5 space-y-3 text-[15px] leading-6 text-foreground">
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>
                          Хостинг — <span className="font-semibold">500–1 000 ₽/мес.</span>
                        </span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>
                          Изменение содержания сайта — ещё{" "}
                          <span className="font-semibold">500–1 000 ₽/мес.</span>
                        </span>
                      </li>
                    </ul>
                    <p className="home-body mt-5 lg:mt-auto lg:pt-6">
                      Изменения содержания включают добавление позиций, изменение цен, создание категорий, изменение
                      иконки приложения и другие правки информации и оформления.
                    </p>
                  </div>

                  <div className="home-card-accent">
                    <p className="home-label text-accent">С NFCMENU всё проще</p>
                    <p className="home-h3 mt-3">
                      Сайт, личный кабинет и самостоятельное управление содержанием — за{" "}
                      <span className="text-accent">990 ₽/мес.</span>
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section id="tariffs" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Тарифы</h2>
              <div className="home-section-gap home-grid-2 items-stretch">
                <article className="home-card flex flex-col">
                  <h3 className="home-label">Ежемесячный</h3>
                  <p className="home-price mt-6">990 ₽</p>
                  <p className="home-body mt-3">в месяц</p>
                  <ul className="mt-8 space-y-3.5 border-t border-line pt-8 text-[15px] leading-6">
                    {MONTH_PLAN_BENEFITS.map((benefit) => (
                      <li key={benefit} className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>{benefit}</span>
                      </li>
                    ))}
                  </ul>
                  <HomePurchaseButton offerCode="month_990" className="home-cta home-btn mt-8">
                    Подключить
                  </HomePurchaseButton>
                </article>

                <article className="home-card-accent relative flex flex-col ring-1 ring-accent/30">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="home-label">На 6 месяцев</h3>
                    <p className="rounded-full bg-accent/15 px-2.5 py-1 text-[11px] font-semibold tracking-[0.06em] text-accent uppercase">
                      Выгодно
                    </p>
                  </div>
                  <p className="home-price mt-6">4 490 ₽</p>
                  <p className="home-body mt-3">за 6 месяцев</p>
                  <p className="mt-4 rounded-2xl border border-accent/35 bg-accent/10 px-3.5 py-3 text-[14px] leading-5 font-semibold text-accent">
                    Экономия 1 450 ₽ — полтора месяца бесплатно
                  </p>
                  <ul className="mt-8 space-y-3.5 border-t border-line/80 pt-8 text-[15px] leading-6">
                    {MONTH_PLAN_BENEFITS.map((benefit) => (
                      <li key={benefit} className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>{benefit}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-6 rounded-2xl border border-accent/45 bg-background/70 px-4 py-4">
                    <p className="home-label text-accent">В подарок</p>
                    <ul className="mt-3 space-y-2.5 text-[15px] leading-6">
                      {SIX_MONTH_HOME_GIFTS.map((benefit) => (
                        <li key={benefit} className="flex gap-3 font-medium">
                          <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                          <span>{benefit}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <HomePurchaseButton offerCode="months6_4490" className="home-cta home-btn mt-8">
                    Подключить
                  </HomePurchaseButton>
                </article>
              </div>
            </div>
          </section>

          <section id="services" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Дополнительные услуги</h2>
              <div className="home-section-gap grid grid-cols-1 gap-4 sm:gap-5">
                <article className="home-card flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
                  <div className="min-w-0 flex-1">
                    <h3 className="home-h3">Полное оформление под ключ</h3>
                    <ul className="mt-4 space-y-2 text-[15px] leading-6 text-foreground">
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Полное оформление страницы заведения</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Добавление до 20 блюд</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Персонализированные QR-флаеры для маркетинга</span>
                      </li>
                    </ul>
                  </div>
                  <div className="flex w-full shrink-0 flex-col items-stretch gap-3 sm:w-auto sm:items-end sm:text-right">
                    <p>
                      <span className="home-price block text-[2rem] sm:text-[2.25rem]">1 490 ₽</span>
                      <span className="home-body mt-1.5 block min-h-[1.5rem]">разовая оплата</span>
                    </p>
                    <HomePurchaseButton
                      offerCode="site_setup_1490"
                      className="home-cta home-btn w-full sm:w-auto"
                    >
                      Заказать
                    </HomePurchaseButton>
                  </div>
                </article>

                <article className="home-card flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
                  <div className="min-w-0 flex-1">
                    <h3 className="home-h3">NFC-стикер для отзывов</h3>
                    <p className="mt-4 text-[15px] leading-6 text-foreground">
                      Просто приложите смартфон к стикеру — и оставьте отзыв на Яндекс Картах всего в два
                      нажатия.
                    </p>
                    <ul className="mt-4 space-y-2 text-[15px] leading-6 text-foreground">
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Как это работает: приложите смартфон и оставьте отзыв</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Бесплатная доставка</span>
                      </li>
                    </ul>
                  </div>
                  <div className="flex w-full shrink-0 flex-col items-stretch gap-3 sm:w-auto sm:items-end sm:text-right">
                    <p>
                      <span className="home-price block text-[2rem] sm:text-[2.25rem]">690 ₽</span>
                      <span className="home-body mt-1.5 block min-h-[1.5rem]">разовая оплата</span>
                    </p>
                    <HomePurchaseButton
                      offerCode="nfc_sticker_690"
                      className="home-cta home-btn w-full sm:w-auto"
                    >
                      Заказать
                    </HomePurchaseButton>
                  </div>
                </article>
              </div>
            </div>
          </section>
        </main>

        <footer className="border-t border-line">
          <div className="mx-auto flex w-full max-w-6xl px-5 py-8 text-sm text-muted sm:px-8">
            <p>NFCMENU</p>
          </div>
        </footer>
      </div>
    </HomePurchaseLeadsProvider>
  );
}
