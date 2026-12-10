# Auth cashiers / КАССА (migration 75)

## Model

- `cashier_accounts` — Auth-пользователи кассиров, жёстко привязанные к `business_id`
- `cashier_invites` — одноразовые приглашения; в БД только `token_hash` (SHA-256 hex)
- **Не связано** с Telegram `business_notification_recipients` / `business_bot_link_tokens`

## Shared orders invariant (future stages)

КАССА — **дополнительный канал** уведомлений и управления уже существующими заказами, а не отдельная система заказов.

| Правило | Следствие |
|---|---|
| Те же `orders` / `order_items` | Не создавать таблицы заказов кассы и не копировать заказы |
| Один заказ — много каналов | Админка / Telegram / КАССА видят **одну** запись |
| Статусы | Только существующие (`new` → `accepted` → `done` → `issued`, `cancelled`) и текущие переходы |
| Изоляция | Любой запрос кассы фильтрует заказы по `business_id` из `assert_active_cashier_account()` / `cashier_accounts`, не с клиента |
| Telegram | Без изменений; касса параллельна |
| Push кассы | Ещё один канал доставки событий о тех же заказах (не создание заказов) |

Этап A (этот файл / migration 75) создаёт **только** Auth + invites. Таблицы заказов, Telegram, guest push и API заказов **не** меняются.

## Auth contract

| Поле | Значение |
|---|---|
| Identity | Синтетический email `c+{sha256…40}@users.nfcmenu.internal` |
| Login UX (Stage B+) | `slug` заведения + `login` + `password` |
| `app_metadata.nfcmenu_role` | `cashier` (обязательно при createUser / consume) |
| Invite TTL | 48 hours |
| PWA / app URL | `https://nfcmenu.pro/kassa` |

## Activation order (partial-failure safe)

1. Validate invite (open, not expired)
2. `auth.admin.createUser` (or reuse orphan Auth user with same synthetic email and no `cashier_accounts` row)
3. `consume_cashier_invite(token_hash, auth_user_id)` via **service_role**
4. If step 3 fails after createUser → **`auth.admin.deleteUser`** immediately
5. Consume is idempotent for the **same** `auth_user_id` after success

## RPCs

| RPC | Caller | Purpose |
|---|---|---|
| `assert_active_cashier_account()` | authenticated (cashier JWT) | Every kassa request: active row + business not blocked/archived + role claim |
| `get_my_cashier_context()` | authenticated | Gate JSON (`cashier_id`, `business_id`, `login`, `display_name`) |
| `consume_cashier_invite(hash, user_id)` | service_role | One-shot activate |
| `owner_disable_cashier(id)` | authenticated owner | `active=false` |
| `owner_enable_cashier(id)` | authenticated owner | Re-enable **same** account (no duplicate Auth user) |

## RLS

- `cashier_accounts`: authenticated SELECT own row or owner’s business rows; no client INSERT/UPDATE/DELETE
- `cashier_invites`: authenticated SELECT for owner’s business; mutations service_role only
- Immutable columns (`business_id`, `auth_user_id`, `login`) protected by trigger

## Stage B — owner admin (no activation / PWA yet)

| Route | Method | Purpose |
|---|---|---|
| `/api/owner/cashiers` | GET | List cashiers + invites (no hashes/emails/tokens) |
| `/api/owner/cashiers/invites` | POST | Create invite; returns `inviteUrl` **once** |
| `/api/owner/cashiers/[cashierId]/disable` | POST | `owner_disable_cashier` + best-effort Auth ban |
| `/api/owner/cashiers/[cashierId]/enable` | POST | `owner_enable_cashier` + unban; same Auth user |

All routes: `requireUserRequest` + `loadOwnBusiness` (never trust client `business_id`).  
UI: «Кассиры (КАССА)» in owner admin — separate from Telegram.

Expired open invites for the same `(business_id, login)` are deleted before creating a new one.  
An active (non-expired) open invite → `409` conflict (no silent second invite).

## Stage C — invite activation

| Route / page | Purpose |
|---|---|
| `/kassa/invite/[token]` | Public activation UI (`https://nfcmenu.pro/kassa/invite/…`) |
| `/invite/[token]` | Legacy redirect → `/kassa/invite/[token]` |
| `GET /api/kassa/invites/[token]` | Peek invite (venue name, login, display name) |
| `POST /api/kassa/invites/[token]/activate` | Password once → createUser → `consume_cashier_invite` → session tokens |

Session: HTTPS JSON `{ access_token, refresh_token }` → client `getKassaSupabase().auth.setSession` (storageKey `nfcmenu-kassa-auth`).  
On consume failure after createUser → `deleteUser`; orphan recovery via same synthetic email.

## Stage D — PWA + persistent session

| Piece | Detail |
|---|---|
| App URL | `https://nfcmenu.pro/kassa` (same origin as site; no kassa subdomain) |
| Manifest | `/kassa/manifest.webmanifest` — name **NFCMENU КАССА**, `start_url`/`scope` `/kassa/` |
| SW | `/kassa/sw.js`, scope `/kassa/`, caches `nfcmenu-kassa-*` only (no `/api/`) |
| Client | `getKassaSupabase()` / `nfcmenu-kassa-auth` (separate from owner `/admin`) |
| Gate | `KassaGate` + `GET /api/kassa/session` (`assert_active_cashier_account`) |
| Login | `POST /api/kassa/login` — slug + login + password |
| Logout | `signOut` + return to login |

Guest `/sw.js` is **not** registered under `/kassa` paths. Invite URLs: `https://nfcmenu.pro/kassa/invite/{token}`.

Local checks:

- `npx --yes tsx scripts/cashier-accounts.check.ts`
- `npx --yes tsx scripts/cashier-owner.check.ts`
- `npx --yes tsx scripts/cashier-activate.check.ts`
- `npx --yes tsx scripts/cashier-kassa-pwa.check.ts`

## Apply

Do **not** apply production SQL from this doc without an explicit request.

1. Review `supabase/safe-migrations/75-cashier-accounts-and-invites.sql`
2. Apply manually in Supabase SQL Editor when approved
3. Local contract checks above
