# hk-solutions — rules for Claude Code

Plan of record: docs/plan/implementation-plan.md (local only, gitignored; never commit docs/plan/). Functional reference: HK-Soln/biztrack-cm (read its docs for flows and edge cases; never copy its code).

Decisions and their reasons: docs/adr/ (start with 0001-architecture-baseline.md). Where an ADR and the plan differ, the ADR wins.

## Never
- Never import Nest, Drizzle, React, node:* or fs/crypto in a `domain` or `application` lib. Those layers run on the API, desktop and mobile.
- Never import scope:core from a product, or another product's libs. Products use @hk/contracts/* and events.
- Never read or write another service's schema. No cross-schema joins.
- Never write to the ledger from a product. Products emit journal intents in events; core's posting engine posts.
- Never reference an account by code in posting logic. Use systemRole.
- Never branch on a country code outside libs/country-packs. Ask the pack, or check a capability via features.isOn.
- Never hardcode a tax rate, payroll rate or threshold. They are effective-dated pack data with a source note.
- Never use JS numbers for money. Decimal strings at boundaries, decimal.js inside, Money from @hk/platform/universal.
- Never add @Global(). Never deep-import a lib; use its src/index.ts.
- Never run server migrations on service start. Never write DROP or RENAME without the contract-migration label.
- Never call a payment provider inside a DB transaction. Never import a provider's own package outside its adapter lib: adapters call providers over HTTP, and a package is allowed only where HTTP is hard or risky, as for S3 (ADR 0076).
- Never log with a template literal or concatenation, and never log tokens, OTPs, ID numbers, phone numbers or request bodies.
- Never weaken a test to make it pass. A failing ledger or money-path test is a stop-and-ask.
- Never commit docs/plan/, .env files or real provider keys. Sandboxes and fakes only.

## Always
- Every business table uses tenantColumns (tenant_id, business_id, version) plus branch_id where branch-owned, has an RLS policy, and is accessed through ScopedRepository.
- Every POST/PUT/PATCH/DELETE handler carries @Idempotent(...) or @IdempotencyExempt(reason). Internal calls use keys `${product}:${aggregate}:${id}:${step}`. Provider calls record an intent first; a timeout is UNKNOWN, never FAILED.
- Every cross-service state change writes an outbox row in the same transaction; every consumer records the event in its inbox in the same transaction.
- Every use case declares `offline: true|false`. Offline use cases have a test that runs them on in-memory/SQLite and on Postgres adapters with identical results.
- Every repository port has a conformance suite; each adapter (infra-pg, infra-sqlite, fakes) passes it.
- Every user-facing string goes through i18n (en, fr; ar later). UI is RTL-safe.
- Ledger and money-path (⚑) work: failure-path tests merge in their own PR before the code.
- One plan row per branch: feat/p<phase>-<short-name>. Conventional commits.
- New products and countries via generators: nx g @hk/tools:product <name>, nx g @hk/tools:country-pack <code>.
- A PR that changes a decision recorded in docs/adr/ adds a new ADR that supersedes it. Accepted ADRs are not edited.
- Before opening a PR: pnpm format:check && pnpm lint:root && nx affected -t lint typecheck test build && npx depcruise apps libs --config .dependency-cruiser.cjs

## Commands
- docker compose -f deploy/compose/docker-compose.yml up -d      local Postgres, Redis, fake providers
- pnpm infra:up / pnpm infra:down                                same stack, waits until healthy (Postgres on 127.0.0.1:54320, Redis on 127.0.0.1:63790, S3-compatible object store on 127.0.0.1:9090, Gotenberg PDF service on 127.0.0.1:30100, Mailpit mail catcher with SMTP on 127.0.0.1:11025 and its page on 127.0.0.1:18025)
- pnpm verify:boundaries                                         self-test of the boundary rules; run after editing eslint.config.mjs, tools/eslint or .dependency-cruiser.cjs
- nx run migrator:serve -- --services core,sales                run migrations (needs DATABASE_URL, as hk_migrator)
- pnpm db:migrate                                                local database: create the roles, build apps/migrator and its image, run it (docs/adr/0063)
- nx g @hk/tools:product <name>                                  new product
- node tools/scripts/core-migration.mjs <name>                   write core's next migration from its table definitions (docs/adr/0062); read every line of it
- nx run-many -t test --projects=tag:runtime:universal,tag:scope:contracts,tag:scope:country-pack,tag:layer:domain,tag:layer:application --configuration=hermes   universal-runtime tests
- HK_TEST_REDIS_URL=redis://127.0.0.1:63790 HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk HK_TEST_S3_ENDPOINT=http://127.0.0.1:9090 HK_TEST_GOTENBERG_URL=http://127.0.0.1:30100 HK_TEST_SMTP_URL=smtp://127.0.0.1:11025 HK_TEST_MAILPIT_URL=http://127.0.0.1:18025 nx affected -t test   also runs the tests that need a real Redis, Postgres, object store, Gotenberg or Mailpit (after pnpm infra:up); CI always does
- pnpm test:hermes                                              the line above plus a compile with the real Hermes compiler (docs/adr/0002)
- pnpm stack:up / pnpm stack:down                              the whole stack in Docker (core :3100, worker :3200, gateway :3300, admin gateway :3400), with its own Redis so tests can run beside it; down stops the apps only (--all everything, --volumes deletes data); secrets in gitignored deploy/compose/.env.local, made once
- pnpm stack:seed                                               the test price books of Cameroon and the UAE (invented prices) into the local stack, through billing; only ever 127.0.0.1; safe to run again
- nx run e2e:e2e                                                end-to-end tests of the Compose stack, on its own stack (project hk-e2e, its own ports): the API, then the built web app in Playwright's Chromium (web on localhost:4310); HK_E2E_<NAME>_PORT moves one that another program holds (HK_E2E_OBJECT_STORE_PORT=9191); -- --testPathPatterns web runs one
- pnpm visual / pnpm visual:update                            screenshot tests of the design system's stories (light, dark, right to left) in Playwright's Linux image, so the images match CI; update writes new images to commit with the change (ADR 0129)
- nx serve web                                                  the web app on localhost:4200, /v1 sent to the stack's gateway (ADR 0137)
- nx storybook client-design-system                            every component, with locale and theme switches, on 127.0.0.1:6006

## Review
- Paths under libs/core/{ledger,accounts,payments*,billing,entitlements}, libs/platform/{db,idempotency,outbox,inbox,internal-auth}, libs/country-packs/*/{tax,payroll}, and any migrations/ need Henson's line-by-line review. Say so in the PR body.
