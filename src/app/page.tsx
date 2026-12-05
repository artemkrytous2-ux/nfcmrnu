import type { Metadata } from "next";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import {
  Bell,
  Gift,
  ListChecks,
  ListOrdered,
  Percent,
  QrCode,
  Settings2,
  ShoppingBag,
  Smartphone,
  Wallet,
  Zap,
} from "lucide-react";
import { HomePurchaseButton, HomePurchaseLeadsProvider } from "@/components/home-purchase-leads";
import { MONTH_PLAN_BENEFITS } from "@/lib/activation-plans";

/** Homepage-only gift line for the 6-month tariff card (marketing copy). */
const SIX_MONTH_HOME_GIFTS = ["Собственный домен в подарок"] as const;

export const metadata: Metadata = {
  title: "NFCMENU",
  description:
    "Меню, услуги, цены и фотографии на одной странице. Клиенты оформляют заказы и заявки, а вы сами управляете содержимым сайта через личный кабинет.",
};

const restaurantExample = "/m/nfcmenu-demo";
const salonExample = "/m/salonkrasotidemo";

const examples = [
  { title: "Кафе и рестораны", href: restaurantExample },
  { title: "Салоны красоты", href: salonExample },
];

/** Weight-only emphasis — inherits parent color (no accent tint in features). */
function HomeEm({ children }: { children: ReactNode }) {
  return <span className="font-semibold">{children}</span>;
}

const essentials: {
  key: string;
  title: ReactNode;
  text: ReactNode;
  icon: LucideIcon;
}[] = [
  {
    key: "zero-commission",
    title: (
      <>
        <HomeEm>0%</HomeEm> комиссии с заказов
      </>
    ),
    text: "Вся выручка с доставки, самовывоза и зала остается у вас — вы не отдаете 25–35% агрегаторам.",
    icon: Percent,
  },
  {
    key: "pwa-app",
    title: "Свое приложение без затрат на разработку",
    text: "Гость в один клик сохраняет ваше меню на главный экран смартфона с вашей иконкой и названием. Вы всегда у него перед глазами — повторных заказов становится больше.",
    icon: Smartphone,
  },
  {
    key: "messenger-orders",
    title: "Заказы мгновенно приходят в Telegram и MAX",
    text: "Клиента никуда не перекидывает: он нажал «Заказать» на сайте — у вас на кухне или на кассе в боте уже появляется уведомление с составом заказа, временем и контактом гостя.",
    icon: Bell,
  },
  {
    key: "order-tracker",
    title: "Гости отслеживают статус заказа онлайн",
    text: "После оформления гость может открыть страницу своего заказа и видеть его актуальный статус. Не нужно звонить заведению или писать кассиру, чтобы узнать, что происходит с заказом.",
    icon: ListChecks,
  },
  {
    key: "trial",
    title: (
      <>
        <HomeEm>7 дней бесплатно</HomeEm> без привязки карты
      </>
    ),
    text: (
      <>
        Запускаете сами за <HomeEm>10 минут</HomeEm> или отдаете нам — перенесем всё ваше меню под ключ за{" "}
        <HomeEm>1 490 ₽</HomeEm>.
      </>
    ),
    icon: Gift,
  },
  {
    key: "payments",
    title: "Удобная оплата: переводом или при получении",
    text: "Гость выбирает удобный способ: оплачивает заказ переводом или рассчитывается при получении. Вы сами определяете, какие способы оплаты доступны вашим гостям.",
    icon: Wallet,
  },
  {
    key: "menu-control",
    title: "Меняете цены и стоп-лист с телефона за 10 секунд",
    text: "Больше не нужно платить дизайнерам и перепечатывать бумажное меню при каждом подорожании продуктов.",
    icon: Settings2,
  },
  {
    key: "qr-print",
    title: "Готовые макеты QR-кодов для печати без дизайнера",
    text: "Система сама генерирует стильные таблички с вашим логотипом и QR-кодом: отдельно для заказов по меню и отдельно для сбора 5-звездочных отзывов на Яндекс Картах и 2ГИС.",
    icon: QrCode,
  },
  {
    key: "speed",
    title: "Работает молниеносно даже на слабом интернете",
    text: "Фотографии блюд сжимаются и кэшируются, а удобная кнопка + позволяет гостю собрать корзину за пару секунд.",
    icon: Zap,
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
    text: "Размещаете ссылку в соцсетях и на картах или ставите QR-код в заведении.",
    icon: QrCode,
  },
  {
    step: "3",
    title: "Принимаете заказы",
    text: "Клиенты оформляют заказы, сохраняют ваше приложение на экран и заказывают снова.",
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
            <h1 className="home-h1">Ваш бизнес — в удобном онлайн-формате</h1>
            <p className="home-lead">
              Меню, услуги, цены и фотографии на одной странице. Клиенты оформляют заказы и заявки, а вы сами управляете
              содержимым сайта через личный кабинет.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <Link href="/try" className="home-cta home-btn">
                Попробовать бесплатно
              </Link>
              <a href="#tariffs" className="home-btn home-btn-ghost">
                Выбрать тариф
              </a>
            </div>
          </div>
        </section>

        <section id="examples" className="scroll-mt-20 border-t border-line">
          <div className="home-shell">
            <h2 className="home-h2">Примеры</h2>
            <div className="home-section-gap home-grid-2">
              {examples.map((example) => (
                <article key={example.href} className="home-card">
                  <h3 className="home-h3">{example.title}</h3>
                  <Link href={example.href} className="home-btn home-btn-ghost mt-6">
                    Открыть пример
                  </Link>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="features" className="scroll-mt-20 border-t border-line">
          <div className="home-shell">
            <h2 className="home-h2">
              Почему заведения подключают NFCMENU за <HomeEm>10 минут</HomeEm>
            </h2>
            <ul className="home-section-gap home-grid-2">
              {essentials.map((item) => {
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
                    Изменения содержания включают добавление новых блюд, изменение цен, создание категорий, изменение
                    иконки приложения и другие правки информации и оформления сайта.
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

              <article className="home-card-accent flex flex-col">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="home-label">На 6 месяцев</h3>
                  <p className="text-[12px] font-semibold tracking-[0.06em] text-accent uppercase">Выгодно</p>
                </div>
                <p className="home-price mt-6">4 490 ₽</p>
                <p className="home-body mt-3">за 6 месяцев</p>
                <ul className="mt-8 space-y-3.5 border-t border-line/80 pt-8 text-[15px] leading-6">
                  {MONTH_PLAN_BENEFITS.map((benefit) => (
                    <li key={benefit} className="flex gap-3">
                      <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                      <span>{benefit}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-6 rounded-2xl border border-accent/40 bg-background/60 px-4 py-4">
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
            <article className="home-card home-section-gap">
              <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                <div className="max-w-xl">
                  <h3 className="home-h3">Настройка сайта под ключ</h3>
                  <p className="home-body mt-3">
                    Создадим и оформим сайт вашего заведения, добавим необходимые материалы и подготовим его к
                    публикации.
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-start gap-4 lg:items-end">
                  <p>
                    <span className="home-price block text-[2rem] sm:text-[2.25rem]">1 490 ₽</span>
                    <span className="home-body mt-2 block">разовая оплата</span>
                  </p>
                  <HomePurchaseButton
                    offerCode="site_setup_1490"
                    className="home-cta home-btn w-full sm:w-auto"
                  >
                    Заказать настройку
                  </HomePurchaseButton>
                </div>
              </div>
            </article>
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
