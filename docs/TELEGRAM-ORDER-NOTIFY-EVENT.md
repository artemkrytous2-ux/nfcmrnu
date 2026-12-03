# Telegram order notifications — событийный kick + резервный Cron

## Архитектура

1. Гостевой заказ → `place_guest_order_idempotent` (та же транзакция) → `enqueue_telegram_order_notification`.
2. При `v_count > 0` enqueue вызывает `kick_telegram_order_notification_worker()`:
   - `pg_net.http_post` на `POST /api/internal/telegram-order-notifications`;
   - HTTP уходит **после COMMIT** (если транзакция откатится — запрос не отправится);
   - ошибки kick глотаются → заказ не ломается.
3. Worker: `claim` (`FOR UPDATE SKIP LOCKED`) → `touch` → Telegram → `mark_sent` / retry.
4. Резервный Cron (тот же HTTP worker) подбирает pending / `next_attempt_at` / stale `processing`.

Параллельной второй очереди нет.

## Защита от дублей и потерь

| Механизм | Роль |
|----------|------|
| `dedup_key` UNIQUE | нет второго outbox-ряда на order+recipient+event |
| replay | не вызывает enqueue |
| `FOR UPDATE SKIP LOCKED` + `claim_token` | событие и Cron не обрабатывают один job параллельно |
| `touch` перед send | устаревший claim не шлёт сообщение |
| Cron резерв | если kick/pg_net/HTTP упал — pending всё равно уйдёт |

Модель доставки Telegram: **at-least-once** (как раньше).

## Очистка outbox

`cleanup_telegram_order_notification_outbox(sent_days=14, failed_days=30, limit=500)`:

- удаляет только `sent` старше retention и **окончательные** `failed`;
- не трогает `pending` / `processing`;
- окно dedup для повторного enqueue ≈ retention `sent` (для `order_created` повторный enqueue штатно не бывает).

Вызов: редко из enqueue (~1/40) и из worker (~5% успешных прогонов).

## Production checklist (вручную)

1. Убедиться, что Vault secret `telegram_order_notify_cron_secret` есть (как у текущего Cron).
2. Опционально: Vault `telegram_order_notify_worker_url` = полный URL worker (иначе default `https://nfcmenu.pro/api/internal/telegram-order-notifications`).
3. Применить `supabase/safe-migrations/67-telegram-order-notify-event-kick.sql` в SQL Editor.
4. Изменить **существующий** Cron job `nfcmenu-telegram-order-notifications` (jobid 1):
   - schedule: с `* * * * *` на `*/5 * * * *`;
   - command / URL / headers / body **не менять**.
5. Проверка: новый заказ → worker в логах почти сразу; Job runs Cron — раз в ~5 минут, Succeeded.

Откат Cron: снова `* * * * *`. Функции 67 можно оставить (kick останется полезным).

## Что не менять этим этапом

- `DEFAULT_TIMEOUT_SEC` / backoff / lease
- формат Telegram-сообщений, бот, Robokassa, guest checkout API
