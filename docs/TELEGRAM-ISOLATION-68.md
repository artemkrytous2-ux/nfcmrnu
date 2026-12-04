# Telegram isolation (миграция 68)

## Правило

Один active Telegram `external_chat_id` может быть получателем уведомлений **только одного** заведения.

## Перед apply на Production

Выполните READ-ONLY проверку конфликтов (без PII в тикетах — маскируйте chat id):

```sql
select
  case
    when char_length(external_chat_id) <= 4 then '****'
    else left(external_chat_id, 2) || '…' || right(external_chat_id, 2)
  end as chat_mask,
  count(distinct business_id) as business_count,
  array_agg(distinct business_id) as business_ids
from public.business_notification_recipients
where channel = 'telegram' and active = true
group by external_chat_id
having count(distinct business_id) > 1;
```

Если строки есть — **не применяйте** 68, пока владельцы не отключат лишние привязки вручную.
Миграция сама остановится с `raise exception` и маскированным отчётом, если конфликты останутся.

## После apply — ручные сценарии A/B

1. T → только A: заказ A приходит с «Заведение: A»; заказ B не приходит.
2. T → B при активном A: отказ без имени чужого заведения.
3. Отключить T от A → подключить к B: успех; имя B в подтверждении.
4. Заказы A больше не приходят на T.
5. Кассирская кнопка на чужом заказе — отказ.
6. `enqueue(business_A, order_B)` → 0 jobs (после 68).
7. Повторный заказ/idempotent — без дубля outbox (dedup_key).
8. Kick + Cron worker — без изменений контракта HTTP.
