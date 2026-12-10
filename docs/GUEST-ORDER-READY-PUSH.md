# Guest order ready — Web Push

## Архитектура

1. Opt-in после оформления → `PushManager.subscribe` → `POST .../orders/[orderId]/push`  
   (capability: `idempotencyKey` + `orderId`).
2. Таблица `guest_order_push_subscriptions` (миграция 72):
   - много устройств на заказ;
   - `UNIQUE(endpoint)`;
   - `ready_notified_at` — успех **после** send;
   - `deliver_claim_*` — lease через `claim_guest_order_push_delivery`;
   - `deliver_attempt_count` / `next_deliver_at` — учёт попыток и backoff после inline fail.
3. Кассир «Готов» (Telegram callback **или** КАССА `mark_ready`, в т.ч. replay) → `notifyGuestOrderReady` → force `next_deliver_at=now` → deliver undelivered. Каждый `orderId` независимо, без debounce.
4. Поздняя подписка при `done` → сразу deliver.
5. 404/410 → delete этой подписки; 429/5xx → до 3 inline-retry, затем increment attempts + `next_deliver_at` (повтор при следующем event: replay «Готов» или late subscribe).
6. SW: title «ВАШ ЗАКАЗ ГОТОВ», body «Можете забирать!» (фиксированный RU copy, без номера заказа). URL → `/m/{slug}?order={id}` (предпочитает `/m/`, не admin). Telegram-карточка кассира не меняется.

Фоновый Cron / internal worker **не используется**: доставка event-driven.

## Retry

| Слой | Поведение |
|------|-----------|
| Inline | до 3 попыток send в одном проходе |
| Per-device state | `ready_notified_at` / `deliver_attempt_count` / `next_deliver_at` |
| Event | Telegram ready + late subscribe (force schedule) |

Модель доставки: **at-least-once** на устройство при успешном event-проходе.  
Автоматического periodic retry нет — повтор только при новом event.

Claim-безопасность: `complete` / `fail` / `delete` требуют одновременно  
`deliver_claim_token = p_claim_token` (не NULL) **и** `deliver_claim_until > now()`.  
Истёкший lease блокирует stale worker даже до того, как новый worker сделал claim.

## Env (не генерировать в репо)

| Переменная | Назначение |
|---|---|
| `VAPID_PUBLIC_KEY` | subscribe |
| `VAPID_PRIVATE_KEY` | подпись |
| `VAPID_SUBJECT` | `mailto:…` или `https://nfcmenu.pro` |

Задать в Timeweb App Platform → переменные приложения. Миграцию 72 применить отдельно в SQL Editor.

## Ограничения

- iOS: только PWA на Домой, 16.4+.
- Нет бесконечных ретраев: после 12 попыток устройство больше не claim-ится.
- Дубль возможен только если push-сервис принял сообщение, а запись `ready_notified_at` стабильно не сохраняется.
- Заказ и статус гостя не зависят от доставки push.
