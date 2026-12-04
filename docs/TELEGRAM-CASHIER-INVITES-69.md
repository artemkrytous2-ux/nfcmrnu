# Telegram cashier invites (migration 69)

## Model

- `business_bot_link_tokens.link_kind`: `owner` | `cashier`
- `business_notification_recipients.recipient_role`: `owner` | `cashier`
- Consume RPC (68 + 69): one active Telegram chat → one business; sets role from token kind; never demotes owner to cashier
- Tokens stored as SHA-256 only; TTL 20 minutes; one-time

## Roles

| Capability | Owner | Cashier |
|---|---|---|
| Owner `/admin` cabinet | yes (`loadOwnBusiness`) | no |
| Create invites / manage Telegram settings | yes | no |
| Order notifications for own `business_id` | yes | yes |
| Order actions via Telegram callbacks | yes (active recipient) | yes (active recipient) |
| Subscription / payments / venue settings | yes | no |

Server checks: owner APIs use session `loadOwnBusiness`; cashier callbacks use `assert_active_cashier_recipient` on the order’s `business_id`. Hiding UI is not sufficient.

## Apply order

1. Migration 68 (one chat — one business) if not applied
2. Migration 69 (`69-telegram-cashier-invites.sql`)

Do not apply production SQL from this doc without an explicit request.
