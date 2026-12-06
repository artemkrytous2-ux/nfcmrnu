# Guest order ready — Web Push

## Архитектура

1. Opt-in после оформления → `PushManager.subscribe` → `POST .../orders/[orderId]/push`  
   (capability: `idempotencyKey` + `orderId`).
2. Таблица `guest_order_push_subscriptions`:
   - много устройств на заказ;
   - `UNIQUE(endpoint)`;
   - `ready_notified_at` — успех **после** send;
   - `deliver_claim_*` — lease через `claim_guest_order_push_delivery`;
   - `deliver_attempt_count` / `next_deliver_at` — backoff для cron.
3. Кассир «Готов» (в т.ч. replay) → `notifyGuestOrderReady` → force `next_deliver_at=now` → deliver undelivered.
4. Поздняя подписка при `done` → сразу deliver.
5. **Cron / backup worker** (как Telegram outbox):  
   `POST /api/internal/guest-order-ready-push`  
   → `list_due_guest_order_ready_push` (order.status=`done`, due, under max attempts)  
   → тот же claim RPC → send.
6. 404/410 → delete этой подписки; 429/5xx → increment attempts + `next_deliver_at`.
7. SW: «ВАШ ЗАКАЗ ГОТОВ» / «Можно забирать!» → `/m/{slug}?order={id}` (предпочитает `/m/`, не admin).

## Retry

| Слой | Поведение |
|------|-----------|
| Inline | до 3 попыток send в одном проходе |
| Per-device state | `ready_notified_at` / `deliver_attempt_count` / `next_deliver_at` |
| Event | Telegram ready + late subscribe (force schedule) |
| Cron | каждые ~5 мин due rows, max **12** attempts/device, backoff до 1 ч |

Модель доставки: **at-least-once** на устройство.

Claim-безопасность: `complete` / `fail` / `delete` требуют одновременно  
`deliver_claim_token = p_claim_token` (не NULL) **и** `deliver_claim_until > now()`.  
Истёкший lease блокирует stale worker даже до того, как новый worker сделал claim.

## Env (не генерировать в репо)

| Переменная | Назначение |
|---|---|
| `VAPID_PUBLIC_KEY` | subscribe |
| `VAPID_PRIVATE_KEY` | подпись |
| `VAPID_SUBJECT` | `mailto:…` или `https://nfcmenu.pro` |
| `GUEST_ORDER_READY_PUSH_CRON_SECRET` | auth worker (`Bearer` или `X-NFCMENU-Cron-Secret`) |

Можно задать тот же секрет, что у Telegram cron, или отдельный.

## Supabase Cron (вручную)

1. Применить `supabase/safe-migrations/72-guest-order-ready-push.sql`.
2. Задать `GUEST_ORDER_READY_PUSH_CRON_SECRET` в app env (Timeweb) и в Vault/cron headers.
3. Создать scheduled job (раз в 5 минут), например:

```sql
-- псевдокод / Supabase Dashboard → Cron
-- POST https://nfcmenu.pro/api/internal/guest-order-ready-push
-- Header: Authorization: Bearer <GUEST_ORDER_READY_PUSH_CRON_SECRET>
-- Body: {"limit":40}
```

Или через `pg_net.http_post` по аналогии с `kick_telegram_order_notification_worker` (опционально, не обязательно для MVP).

## Ограничения

- iOS: только PWA на Домой, 16.4+.
- Нет бесконечных ретраев: после 12 попыток устройство больше не claim-ится.
- Дубль возможен только если push-сервис принял сообщение, а запись `ready_notified_at` стабильно не сохраняется.
