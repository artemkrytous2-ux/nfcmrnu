import type { Metadata } from "next";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import {
  Bell,
  Check,
  LayoutDashboard,
  ListOrdered,
  Megaphone,
  MessageCircle,
  MonitorSmartphone,
  Palette,
  QrCode,
  ShoppingBag,
  Smartphone,
  UserPlus,
} from "lucide-react";
import { HomeExamples, type HomeExampleTab } from "@/components/home-examples";
import { HomeFaq } from "@/components/home-faq";
import { HomePurchaseButton, HomePurchaseLeadsProvider } from "@/components/home-purchase-leads";

/**
 * Shared tariff inclusions for both homepage plans (differ only by period/price).
 * Verified against product: public menu/PWA, QR, guest orders + Mini App,
 * kassa + staff Telegram, ready/marketing push, owner cabinet.
 */
const HOME_TARIFF_INCLUDED = [
  "Сайт и приложение под брендом заведения",
  "Электронное меню и QR-коды",
  "Приём заказов через сайт, приложение и Telegram Mini App",
  "Приложение кассира и приём заказов в Telegram",
  "Push-уведомления о готовности заказов и акциях",
  "Личный кабинет и управление заведением",
] as const;

export const metadata: Metadata = {
  title: "NFCMENU — приём и обработка заказов в одном сервисе",
  description:
    "Собственный сайт и приложение для клиентов, кабинет владельца, приложение кассира, приём заказов, трекер статуса и уведомления — в одном сервисе.",
};

const homeExampleTabs: readonly HomeExampleTab[] = [
  {
    key: "site",
    label: "Сайт",
    text: "Реальное меню с категориями, фотографиями и ценами — как гости видят страницу и приложение заведения.",
    href: "/m/nfcmenu-demo",
    cta: "Посмотреть сайт / приложение",
    external: false,
  },
  {
    key: "telegram",
    label: "Telegram",
    text: "Тот же пример в Telegram: меню и оформление заказа через бота Mini App.",
    href: "https://t.me/testo_tomato_bot",
    cta: "Посмотреть в Telegram",
    external: true,
  },
  {
    key: "kassa",
    label: "Касса",
    text: "Все заказы в одном месте. Принимайте заказы и меняйте их статус",
    image: {
      src: "/home/kassa-order-example.jpg",
      alt: "Приложение кассира: поступивший заказ в статусе «Новый»",
      width: 1125,
      height: 1420,
    },
  },
  {
    key: "owner",
    label: "Кабинет владельца",
    text: "Управляйте заведением, заказами и продвижением в одном кабинете",
    images: [
      {
        src: "/home/owner-cabinet-menu.jpg",
        alt: "Кабинет владельца: управление меню и категориями заведения",
        width: 1117,
        height: 2175,
      },
    ],
  },
];

/** Capabilities — only features verified in product code. */
const advantages: {
  key: string;
  title: string;
  text: string;
  icon: LucideIcon;
}[] = [
  {
    key: "venue-site",
    title: "Собственный сайт заведения",
    text: "Меню, фотографии, цены, акции и информация о заведении на собственной странице под вашим брендом.",
    icon: MonitorSmartphone,
  },
  {
    key: "owner-cabinet",
    title: "Личный кабинет владельца",
    text: "Самостоятельно управляйте содержимым сайта, меню, ценами, фотографиями и оформлением. Без программистов.",
    icon: LayoutDashboard,
  },
  {
    key: "venue-app",
    title: "Собственное приложение",
    text: "Приложение с названием, логотипом и оформлением вашего заведения, которое гости могут установить на телефон.",
    icon: Smartphone,
  },
  {
    key: "direct-orders",
    title: "Прямые заказы без комиссий",
    text: "Принимайте заказы заранее, в том числе до прихода гостя. Не теряйте продажи из-за очередей и не платите NFCMENU комиссию с каждого заказа.",
    icon: ShoppingBag,
  },
  {
    key: "cashier-app",
    title: "Касса для сотрудников",
    text: "Принимайте заказы, управляйте их статусами и отмечайте готовность к выдаче в одном приложении.",
    icon: ListOrdered,
  },
  {
    key: "ready-notify",
    title: "Автоматические уведомления",
    text: "Гость получает уведомление о готовности заказа и может забрать его, не ожидая у стойки.",
    icon: Bell,
  },
  {
    key: "guest-return",
    title: "Возвращение клиентов",
    text: "Отправляйте подписанным гостям уведомления об акциях, скидках и специальных предложениях, стимулируя повторные заказы.",
    icon: Megaphone,
  },
  {
    key: "telegram-orders",
    title: "Заказы через Telegram",
    text: "Собственный бот и Mini App заведения. Гости могут оформлять заказы прямо в Telegram без установки дополнительного приложения.",
    icon: MessageCircle,
  },
];

/** FAQ copy verified against production features (Mini App, kassa, staff Telegram, ready push, marketing). */
const homeFaqItems = [
  {
    question: "Нужно ли клиентам устанавливать приложение?",
    answer:
      "Нет. Клиент может открыть меню по QR-коду или ссылке прямо в браузере. Также он может установить приложение заведения на экран телефона или оформить заказ через Telegram, если у заведения подключён Mini App.",
  },
  {
    question: "Можно ли принимать заказы через Telegram?",
    answer:
      "Да. К заведению можно подключить Telegram Mini App: гости открывают меню и оформляют заказ прямо в Telegram.",
  },
  {
    question: "Как сотрудники будут получать заказы?",
    answer:
      "Сотрудники принимают и обрабатывают заказы в приложении кассира. Дополнительно новые заказы можно получать в Telegram — через подключение уведомлений для владельца и кассиров.",
  },
  {
    question: "Как клиент узнает, что заказ готов?",
    answer:
      "Клиент получает уведомление о готовности заказа: через push в приложении заведения или через Telegram, если заказ оформлен в Mini App и канал уведомлений доступен.",
  },
  {
    question: "Как возвращать клиентов в заведение?",
    answer:
      "Вы можете отправлять уведомления об акциях, скидках и специальных предложениях гостям, которые подписались на уведомления вашего заведения (Web Push и/или Telegram).",
  },
  {
    question: "Можно ли попробовать NFCMENU бесплатно?",
    answer:
      "Да. После регистрации вы получаете 14 дней бесплатного пробного периода, чтобы настроить заведение и протестировать сервис.",
  },
  {
    question: "Будет ли у заведения собственное приложение?",
    answer:
      "Да. Вы можете оформить приложение с названием, логотипом и меню своего заведения — гости сохраняют его на экран телефона.",
  },
  {
    question: "Можно ли самостоятельно менять меню и цены?",
    answer:
      "Да. В личном кабинете владельца можно редактировать меню, фотографии, цены и доступность блюд без программистов.",
  },
  {
    question: "Нужен ли отдельный сайт?",
    answer:
      "Нет. NFCMENU предоставляет собственную страницу заведения с меню и возможностью оформления заказов.",
  },
  {
    question: "Сложно ли подключить NFCMENU?",
    answer:
      "Зарегистрируйте заведение, добавьте меню и при необходимости подключите каналы приёма заказов — кассу, Telegram Mini App и уведомления.",
  },
] as const;

const howItWorks = [
  {
    step: "Шаг 1",
    title: "Зарегистрируйте заведение",
    text: "Создайте личный кабинет и получите 14 дней бесплатного доступа к NFCMENU.",
    icon: UserPlus,
  },
  {
    step: "Шаг 2",
    title: "Настройте под свой бренд",
    text: "Добавьте логотип, фотографии, меню, цены и оформление через кабинет владельца.",
    icon: Palette,
  },
  {
    step: "Шаг 3",
    title: "Разместите QR-код",
    text: "Разместите QR-код на столах, у кассы или на рекламных материалах. Гости смогут открыть меню и оформить заказ со своего телефона.",
    icon: QrCode,
  },
  {
    step: "Шаг 4",
    title: "Принимайте заказы и возвращайте гостей",
    text: "Принимайте заказы через кассу, уведомляйте гостей о готовности и отправляйте специальные предложения подписанным клиентам.",
    icon: ShoppingBag,
  },
];

export default function Home() {
  return (
    <HomePurchaseLeadsProvider>
      <div id="top" className="home flex min-h-full flex-1 flex-col bg-background text-foreground">
        <header className="sticky top-0 z-20 border-b border-line bg-background/90 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-4 py-2.5 sm:gap-4 sm:px-8 sm:py-3">
            <Link href="/" className="shrink-0 text-[14px] font-extrabold tracking-[0.04em] text-accent uppercase sm:text-[15px]">
              NFCMENU
            </Link>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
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
              <h1 className="home-h1">Не теряйте клиентов из-за очередей. Возвращайте их уведомлениями.</h1>
              <p className="home-lead">
                Собственное приложение для вашего заведения. Принимайте заказы заранее, уведомляйте о готовности и
                возвращайте гостей акциями — без комиссий с заказов.
              </p>
              <div className="mt-6 flex flex-col gap-3 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center">
                <Link href="/try" className="home-cta home-btn">
                  Попробовать 14 дней бесплатно
                </Link>
                <HomePurchaseButton offerCode="site_setup_1790" className="home-btn home-btn-ghost">
                  Заказать под ключ — 1 790 ₽
                </HomePurchaseButton>
              </div>
            </div>
          </section>

          <section id="examples" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <HomeExamples tabs={homeExampleTabs} />
            </div>
          </section>

          <section id="advantages" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">8 возможностей для вашего бизнеса</h2>
              <p className="home-lead mt-4 max-w-3xl">
                От собственного сайта и приложения до приёма заказов и возвращения гостей — всё в одном сервисе.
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
              <p className="home-lead mt-4 max-w-3xl">
                От регистрации до первого заказа — всего 4 шага.
              </p>
              <ol className="home-section-gap home-grid-2">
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

          <section id="savings" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Сколько вы сэкономите?</h2>
              <div className="home-section-gap home-card min-w-0">
                <p className="home-body">
                  Создание собственного приложения или Telegram-бота для заказов с аналогичным
                  функционалом:
                </p>
                <ul className="mt-4 space-y-2 text-[15px] leading-6 text-foreground">
                  <li className="flex gap-3">
                    <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted" aria-hidden="true" />
                    <span>
                      Разработка — от <span className="font-semibold">25 000 ₽</span>
                    </span>
                  </li>
                  <li className="flex gap-3">
                    <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted" aria-hidden="true" />
                    <span>
                      Хостинг и редактирование сайта — до{" "}
                      <span className="font-semibold">1 500 ₽</span> в месяц
                    </span>
                  </li>
                </ul>
                <div className="mt-5 rounded-2xl border border-accent/35 bg-accent/10 px-4 py-4">
                  <p className="text-[15px] font-semibold leading-6 text-foreground">
                    С NFCMENU — <span className="text-accent">1 790 ₽</span>
                  </p>
                  <p className="mt-1.5 text-sm leading-5 text-muted">
                    Настройка под ключ + 30 дней подписки.
                  </p>
                </div>
              </div>
            </div>
          </section>

          <section id="tariffs" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Тарифы</h2>
              <div className="home-section-gap home-tariff-grid">
                <article className="home-tariff-card">
                  <div className="home-tariff-head">
                    <h3 className="home-label">Ежемесячный</h3>
                  </div>
                  <p className="home-tariff-price">990 ₽</p>
                  <p className="home-tariff-meta">
                    <span>в месяц</span>
                  </p>
                  <ul className="home-tariff-list">
                    {HOME_TARIFF_INCLUDED.map((benefit) => (
                      <li key={benefit}>
                        <Check className="home-tariff-check" aria-hidden="true" strokeWidth={2.25} />
                        <span>{benefit}</span>
                      </li>
                    ))}
                  </ul>
                  <HomePurchaseButton offerCode="month_990" className="home-cta home-btn home-tariff-cta">
                    Подключить
                  </HomePurchaseButton>
                </article>

                <article className="home-tariff-card home-tariff-card--featured">
                  <div className="home-tariff-head">
                    <h3 className="home-label">На 6 месяцев</h3>
                    <span className="home-tariff-badge">Выгодно</span>
                  </div>
                  <p className="home-tariff-price">4 490 ₽</p>
                  <p className="home-tariff-meta">
                    <span>за 6 месяцев</span>
                    <span className="home-tariff-save">Экономия 1 450 ₽</span>
                  </p>
                  <ul className="home-tariff-list">
                    {HOME_TARIFF_INCLUDED.map((benefit) => (
                      <li key={benefit}>
                        <Check className="home-tariff-check" aria-hidden="true" strokeWidth={2.25} />
                        <span>{benefit}</span>
                      </li>
                    ))}
                  </ul>
                  <HomePurchaseButton offerCode="months6_4490" className="home-cta home-btn home-tariff-cta">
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
                    <h3 className="home-h3">Настройка под ключ</h3>
                    <ul className="mt-4 space-y-2 text-[15px] leading-6 text-foreground">
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Настройка приложения заведения</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Заполнение меню — до 20 блюд</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>Оформление под заведение</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span>30 дней подписки NFCMENU в подарок</span>
                      </li>
                    </ul>
                  </div>
                  <div className="flex w-full shrink-0 flex-col items-stretch gap-3 sm:w-auto sm:items-end sm:text-right">
                    <p>
                      <span className="home-price block text-[2rem] sm:text-[2.25rem]">1 790 ₽</span>
                      <span className="home-body mt-1.5 block min-h-[1.5rem]">разовая оплата</span>
                    </p>
                    <HomePurchaseButton
                      offerCode="site_setup_1790"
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

          <section id="faq" className="scroll-mt-20 border-t border-line">
            <div className="home-shell">
              <h2 className="home-h2">Частые вопросы</h2>
              <p className="home-lead mt-4 max-w-3xl">Всё, что нужно знать перед подключением</p>
              <HomeFaq items={homeFaqItems} />
              <div className="home-faq-cta">
                <p className="home-h3">Готовы подключить своё заведение?</p>
                <div className="mt-5">
                  <a href="#top" className="home-cta home-btn">
                    Вернуться к созданию заведения
                  </a>
                </div>
              </div>
            </div>
          </section>
        </main>

        <footer className="border-t border-line">
          <div className="mx-auto flex w-full max-w-6xl px-4 py-6 text-sm text-muted sm:px-8 sm:py-8">
            <p>NFCMENU</p>
          </div>
        </footer>
      </div>
    </HomePurchaseLeadsProvider>
  );
}
