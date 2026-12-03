# Защита гостевых заказов NFCMENU

Создание заказа **не использует** внешние CAPTCHA и не обращается к сторонним challenge-скриптам.

## Путь заказа

- Клиент: форма в `order-cart` → `GET /api/m/[slug]/order-form` (ticket) → `POST /api/m/[slug]/orders`
- Сервер: `placeGuestOrder` → RPC `place_guest_order_idempotent` → `place_order` (только `service_role`)
- Цены и состав: сервер читает `products` своего заведения; клиентские цены игнорируются

## Слои защиты

| Слой | Где | Поведение |
|------|-----|-----------|
| Honeypot `website` | TS, до create | Непустое → **400**, заказ не создаётся |
| Form ticket | `GET …/order-form` + POST | Server-minted `formOpenedAt` + HMAC; возраст &lt; **1.5 с** → **400** |
| IP + slug | `consume_guest_order_rate_limit` | **20 / 60 с**, только при одиночном валидном `X-Real-IP` или однохостовом `X-Forwarded-For` |
| Телефон + slug | RPC | **8 / 60 с** |
| Заведение | RPC | **40 / 60 с** |
| Idempotency | `guest_order_requests` | Тот же ключ+hash → replay; другой hash → **409** |
| Venue gates | TS | published, not blocked, `active`, `order_enabled` |
| Платежи | TS + RPC | только `on_pickup` / `manual_transfer` по settings |

Превышение rate limit → **HTTP 429**, заказ не создаётся.

**Replay** (тот же idempotency key + тот же request hash) пропускает honeypot, timing и IP-consume; RPC возвращает уже созданный заказ.

## HMAC form ticket

Секрет (в порядке приоритета):

1. Опционально `GUEST_ORDER_FORM_SECRET`
2. Иначе производный ключ от `SUPABASE_SERVICE_ROLE_KEY` (нужен для заказов)

Клиент не может подставить произвольный старый `formOpenedAt` без валидной подписи. Даже с валидным ticket остаются лимиты phone / venue / IP.

## ENV

### Нужны

| Переменная | Назначение |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | RPC / idempotency / rate buckets / (HMAC, если нет отдельного секрета) |
| `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL` | клиент и сервер Supabase |

### Опционально

| Переменная | Назначение |
|---|---|
| `GUEST_ORDER_FORM_SECRET` | отдельный HMAC для form ticket |

### Устаревшие (удалить из Timeweb / локального env)

| Переменная |
|---|
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` |
| `TURNSTILE_SECRET_KEY` |

## Проверка

1. Заказ `on_pickup` и `manual_transfer` без ожидания CAPTCHA.
2. Повтор с тем же idempotency key → `replay: true`.
3. Тот же ключ, другой состав → **409**.
4. Honeypot / submit &lt; 1.5 с → **400**.
5. Превышение лимитов → **429**.
