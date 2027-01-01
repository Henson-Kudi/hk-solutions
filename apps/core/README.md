# core

Core's HTTP server (ADR 0065). It puts core together with `@hk/core/assembly` and serves it.

Its routes come service by service (plan row 3.11). So far:

| Route                                                 | For                               | What                                                                                                                                                         |
| ----------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /internal/sessions/authenticate`                | the gateway's token               | Whose session is this? (ADR 0067)                                                                                                                            |
| `POST /internal/admissions`                           | the gateway's token               | May this request go through? (ADR 0067)                                                                                                                      |
| `POST /auth/...`, twelve routes                       | the gateway, forwarding           | Signing up, signing in, refreshing, resetting a password (ADR 0080), an invite's preview (ADR 0084), signing in with a passkey (ADR 0085)                    |
| `/me/...`, thirteen routes                            | a person token                    | Their sessions, signing out, their password (ADR 0081), their businesses (ADR 0082), accepting an invite (ADR 0084), their passkeys (ADR 0085)               |
| `/invites/...`, four routes                           | a user token                      | Inviting people into the business, and the invites waiting (ADR 0084)                                                                                        |
| `/members...`, six routes                             | a user token                      | The members of the business; changing a role and removing need a step-up (ADR 0097)                                                                          |
| `/roles...`, four routes                              | a user token                      | The roles of the business; changing one needs a step-up (ADR 0096)                                                                                           |
| `POST /me/businesses`, `/onboarding...`, three routes | a person token, then a user token | Creating a business, its books and its products (ADR 0098)                                                                                                   |
| `/business`, `/business/legal-details`, three routes  | a user token                      | The business; changing its legal details needs a step-up (ADR 0099)                                                                                          |
| `/branches...`, `/warehouses...`, ten routes          | a user token                      | The branches and warehouses of the business (ADR 0100)                                                                                                       |
| `/entitlements`, `/billing`, `/billing/quote`         | a user token                      | Its products, what it pays, and what a choice would cost (ADR 0101)                                                                                          |
| `/billing/...`, six routes that change it             | a user token                      | Its products, its cycle, the charge to pay; cancelling needs a step-up (ADR 0103)                                                                            |
| `/accounts`, and under it                             | a user token                      | Its chart of accounts: seen, added to, changed, archived (ADR 0104)                                                                                          |
| `/ledger/...`                                         | a user token                      | Its journals, periods, opening balances, failed postings and reports; reopening a period needs a step-up (ADR 0105, ADR 0106)                                |
| `/contacts`, and under it                             | a user token                      | Its customers, suppliers and employees; identity documents need `contacts:kyc` (ADR 0107)                                                                    |
| `GET /audit-events`, `GET /me/audit-events`           | a user token, a person token      | The business's audit trail, with `audit:view`; a person's own (ADR 0108)                                                                                     |
| `/catalog`, and under it                              | a user token                      | Its units, categories, brands and attributes (`catalog:configure`, ADR 0109); its items, kits and variants (`catalog:create`, `update`, `archive`, ADR 0110) |
| `/documents`, and under it                            | a user token                      | How its documents are numbered and look, and a sample (`documents:configure`, ADR 0111)                                                                      |
| `/files`, and under it                                | a user token                      | Uploads; what a file is, for its uploader; bytes only through the owner: the logo, a contact's KYC (ADR 0112)                                                |
| `GET /countries`                                      | a person token                    | What each country asks of a business (ADR 0099)                                                                                                              |
| `GET /health/live`, `/health/ready`                   | anyone, not routed                | Alive, and ready                                                                                                                                             |
| `GET /metrics`                                        | anyone, not routed                | Prometheus                                                                                                                                                   |

## Running it

```sh
pnpm infra:up
pnpm db:migrate
DATABASE_URL=postgres://hk_core_app:local-core@127.0.0.1:54320/hk \
IDENTITY_OTP_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))") \
INTERNAL_AUTH_TRUSTED_KEYS='{"gateway":[<the gateway's public key, as a JWK>]}' \
IDENTITY_STEP_UP_SIGNING_KEY='<a private P-256 key of core's own, as a JWK with a kid>' \
IDENTITY_TOTP_KEY="local-1:$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")" \
REQUEST_FINGERPRINT_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))") \
REGISTRATION_INDEX_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))") \
BILLING_PRICE_MOVE_NOTICE_DAYS=30 BILLING_RENEWAL_LEAD_DAYS=7 BILLING_CHARGE_VALID_DAYS=7 \
BILLING_EXPIRY_MARGIN_HOURS=48 \
SMTP_URL=smtp://127.0.0.1:11025 SMTP_REQUIRE_TLS=false EMAIL_FROM='HK <no-reply@hk.localhost>' \
INVITE_LINK_BASE=http://hk.localhost/invite RECOVERY_LINK_BASE=http://hk.localhost/recovery \
IDENTIFIER_CHANGE_LINK_BASE=http://hk.localhost/identifier-change \
STAFF_INVITE_LINK_BASE=http://admin.hk.localhost/join \
  pnpm nx run core:serve
```

The email it sends, codes among them, shows in Mailpit at http://127.0.0.1:18025.

## Configuration

| Variable                         | What                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | Where to connect, as `hk_core_app`, which owns nothing. Never logged.                                                                                                                                                                                                                                                                    |
| `IDENTITY_OTP_SECRET`            | Keys the one-time codes: at least 32 random bytes, as base64. The same on every copy.                                                                                                                                                                                                                                                    |
| `INTERNAL_AUTH_TRUSTED_KEYS`     | JSON: the public keys of the services whose tokens core accepts, by service name.                                                                                                                                                                                                                                                        |
| `IDENTITY_STEP_UP_SIGNING_KEY`   | JSON: the private P-256 key, with a `kid`, core signs step-up tokens with (ADR 0086). Core's own, not the gateway's; a service with step-up actions is given its public half. A secret: never logged.                                                                                                                                    |
| `IDENTITY_TOTP_KEY`              | The keys the authenticator apps' secrets are sealed with (ADR 0087): `id:base64` of 32 random bytes, separated by commas. The first seals, every one opens: to change key, put the new one first and keep the old one until no secret uses it. The same on every copy. A secret: never logged.                                           |
| `REQUEST_FINGERPRINT_KEY`        | Keys the fingerprint of each request that the idempotency and step-up tables keep and a step-up token carries (ADR 0089): at least 32 random bytes, as base64. The same on every copy, and on every service that runs a step-up action. Changing it refuses, with 422, retries of requests made in the last day. A secret: never logged. |
| `REGISTRATION_INDEX_KEY`         | Keys the fingerprints of the registration index, which HK's staff use to find an ID number held in several accounts (ADR 0141): at least 32 random bytes, as base64. The same on every copy. After changing it, run `node index-registrations.js` again. A secret: never logged.                                                         |
| `BILLING_PRICE_MOVE_NOTICE_DAYS` | HK's own billing settings, in whole days. **No default:** they are decided, not assumed.                                                                                                                                                                                                                                                 |
| `BILLING_RENEWAL_LEAD_DAYS`      |                                                                                                                                                                                                                                                                                                                                          |
| `BILLING_CHARGE_VALID_DAYS`      |                                                                                                                                                                                                                                                                                                                                          |
| `BILLING_EXPIRY_MARGIN_HOURS`    | Hours after a charge's expiry before the renewals scheduler expires it (ADR 0077). No default.                                                                                                                                                                                                                                           |
| `APP_NAME`                       | The name in a message. `HK` by default.                                                                                                                                                                                                                                                                                                  |
| `SMTP_URL`                       | Where email goes: `smtp://` or `smtps://`, with any user and password. Unset: no email sent (ADR 0083).                                                                                                                                                                                                                                  |
| `EMAIL_FROM`                     | Who email is from, `HK <no-reply@example.com>`. Needed with `SMTP_URL`.                                                                                                                                                                                                                                                                  |
| `SMTP_REQUIRE_TLS`               | Refuse to send unencrypted. `true` by default; only a local catcher (Mailpit) sets `false`.                                                                                                                                                                                                                                              |
| `INVITE_LINK_BASE`               | The page an invite link opens, such as `https://app.example.com/invite`; the token follows after `#` (ADR 0084). No default.                                                                                                                                                                                                             |
| `RECOVERY_LINK_BASE`             | The page a recovery notice's cancel link opens, such as `https://app.example.com/recovery`; the token follows after `#` (ADR 0090). No default.                                                                                                                                                                                          |
| `IDENTIFIER_CHANGE_LINK_BASE`    | The page the cancel link of a phone number or email change opens, such as `https://app.example.com/identifier-change`; the token follows after `#` (ADR 0092). No default.                                                                                                                                                               |
| `STAFF_INVITE_LINK_BASE`         | The page of the admin website a member of HK's staff opens to join, such as `https://admin.example.com/join`; the token follows after `#` (ADR 0120). No default.                                                                                                                                                                        |
| `PASSKEY_RP_ID`                  | The domain passkeys belong to, such as `example.com`: the registrable domain, so its subdomains share them. **One-way**: changing it means every passkey is registered again. Unset: passkeys are off, and their routes answer 404 `IDENTITY_PASSKEYS_OFF` (ADR 0085).                                                                   |
| `PASSKEY_ORIGINS`                | Where a passkey answer may come from, comma-separated: `https://app.example.com`, `android:apk-key-hash:...`. Each the domain or under it. Needed with `PASSKEY_RP_ID`.                                                                                                                                                                  |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`  | As every service (`@hk/platform/config`).                                                                                                                                                                                                                                                                                                |

A missing or bad variable stops the start, with one log line that names it and never its value.

## The first administrator

HK's staff join by invitation only (ADR 0120). The first invitation has no one to send it, so an
operator makes it on the server, once, while there is no staff at all, with core's configuration
and after the migrations:

```sh
docker compose run --rm core node start-platform.js --email ada@example.com --name "Ada Example"
```

It writes the link to the terminal and nowhere else; the log only learns the invitation's id and
when it stops working. The link works once, for 72 hours. Run again before anyone joined, the
command replaces it. Once there is staff, it refuses: everyone else is invited from the admin
website. ADR 0087 asks that two operators run it together.

## Filling the registration index

HK's staff find an ID number held in several accounts through the registration index (ADR 0141).
Saving a business keeps its lines up to date. Businesses saved before migration 0021, and every
business after `REGISTRATION_INDEX_KEY` changes, need this once, after the migrations:

```sh
docker compose run --rm core node index-registrations.js
```

It visits every business in turn, each inside its own wall, and replaces its lines: running it
again is safe. It writes counts only, never a number, a name or an id.

## What every request goes through

1. **A request id**, on the response and on every log line.
2. **Who is calling** (ADR 0007). No valid token, no entry: 401. A person's request runs as their
   business, so the database itself hides every other business's rows.
3. **A write runs once** (ADR 0006), or its route says why it needs no key. A write route that
   says neither does not run.
4. **Errors as problem details.** The caller gets a code; what went wrong inside stays in the log.
   A session that is not live is a 401 and a product the business lacks is a 402
   (`src/app/refusal-status.ts`); every other refusal has the status of its kind.

**Only two things are open without a token:** `/health/*` and `/metrics`. The gateway does not
route them.

## Ready and alive

- `GET /health/live`: 200 while the process works.
- `GET /health/ready`: 200 when the database answers **and core's schema has had every migration
  this release was built with**. Otherwise 503, naming the check that failed and nothing more.

The server never applies a migration. On an older schema it starts, stays alive and waits for
`apps/migrator`. A schema that is ahead is fine: that is a roll-back of the code.

## Adding a route

1. Write the controller in the service's own lib or here, and add it to `CORE_CONTROLLERS` in
   `src/app/app.module.ts`. A controller that is served without being on that list fails a test.
2. Say who may call it: `@RequirePermission(…)` for people, `@RequireScope(…)` for services. A
   scope a service may ask for is listed in `serviceScopes` (`src/app/core-parts.ts`).
3. On a write, say what a repeat does: `@Idempotent()` or `@IdempotencyExempt(reason)`. For a use
   case that opens its own transactions, as most of core's do, `@Idempotent({ transactions: 'own' })`
   (ADR 0066): it must be safe to run twice, and the route has a test that does.
4. **Inject by token**: `@Inject(CORE) private readonly core: Core`. Never by type alone: the
   build does not write the types, and Nest would inject nothing without saying so. A test
   (`findImplicitInjections`) fails if any class does.

## Not there yet

- **No message can be sent.** No provider of SMS, email or WhatsApp is written, so the server is
  given no sender.
- **Nothing is written to the audit trail** (see `@hk/core/assembly`).

## Tests

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test core
```

`nx test` builds the app first.

- `app/config.spec.ts`, `app/migrations-check.spec.ts`: no database.
- `app/core-app.integration.spec.ts`: the server as it is served, on a throwaway schema, with one
  controller the test brings: who gets in, a write once, errors, ready or not, stopping.
- `built-app.integration.spec.ts`: the built server, run as a process. This is where the build
  shows: it starts, puts core together and answers through the guard.
