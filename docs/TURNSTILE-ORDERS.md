# Cloudflare Turnstile для гостевых заказов NFCMENU

## Что защищает

- Новые заказы через `POST /api/m/[slug]/orders` требуют серверную проверку Turnstile (Siteverify).
- Повтор с тем же `idempotencyKey` и тем же составом (**replay**) проходит **без** CAPTCHA.
- Секретный ключ только в серверном ENV (`TURNSTILE_SECRET_KEY`), в браузер не попадает.

## Cloudflare

1. Войдите в [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Turnstile**.
2. **Add widget**:
   - Domain: `nfcmenu.pro` (и `localhost` для локальной проверки, если нужно).
   - Widget mode: **Managed** (рекомендуется) или **Non-interactive**.
3. Скопируйте:
   - **Site Key** → публичный ключ виджета;
   - **Secret Key** → только сервер.

## Timeweb (App Platform) — ENV

Добавьте в переменные окружения приложения (не в клиентский бандл секреты):

| Переменная | Где | Назначение |
|---|---|---|
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Timeweb ENV (публичная) | Виджет на `/m/[slug]` |
| `TURNSTILE_SECRET_KEY` | Timeweb ENV (**секрет**) | Siteverify на сервере |
| `SUPABASE_SERVICE_ROLE_KEY` | Timeweb ENV (**секрет**) | RPC идемпотентности / чтение заказов |

После изменения ENV — redeploy приложения.

Локально (`.env.local`, не коммитить секреты):

```env
NEXT_PUBLIC_TURNSTILE_SITE_KEY=...
TURNSTILE_SECRET_KEY=...
```

## Порядок запуска пилота

1. Применить SQL `supabase/safe-migrations/55-guest-order-idempotency.sql` в Supabase (отдельно согласовать).
2. Прописать Turnstile + `SUPABASE_SERVICE_ROLE_KEY` в Timeweb.
3. Задеплоить код с API заказов и виджетом.
4. Проверить: новый заказ с виджетом; повтор сети без новой CAPTCHA; отказ при пустом/битом токене.

## Замечания

- Без обеих Turnstile-переменных **новый** заказ вернёт 503 («проверка не настроена»).
- Лимиты: 8 create/мин на телефон+slug и 40 create/мин на заведение (в SQL).
