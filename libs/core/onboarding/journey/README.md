# core/onboarding/journey

The journey from a person who signs up to a business on trial (plan row 3.10), for Cameroon and
for the UAE: identity, tenancy, the chart of accounts, the ledger, entitlements, billing and
onboarding, put together by `@hk/core/assembly` as the server puts them together, on one
PostgreSQL database, with each country's real pack. It is that lib's test (ADR 0064).

It goes on from the trial to a paid period: what the business uses is counted, a charge is
issued, its payment is confirmed, and the access that goes with it is written in the same
transaction.

`deployment-settings.journey.spec.ts` makes core twice with different settings and tells the two
apart: the journey itself would pass with any key for the one-time codes.

This lib holds tests and nothing else. Nothing imports it.

## Why it is a lib of its own

- **It needs every service of core, their PostgreSQL storage and the real country packs
  together.** No layer of a core lib may import all of those. This lib is tagged `scope:core` and
  `type:test`, with no layer, as `core/ledger/golden` is.
- **It is where a claim one service makes about another is checked with the other really
  there** (ADR 0056, ADR 0057). Each service's own tests use a stand-in for its neighbours.

## What is real and what is not

- **Real:** every service of core, its storage, the hashing and the one-time codes, the packs.
- **Not real:**
  - the senders of messages, so nothing leaves the machine;
  - the price books, whose prices are invented;
  - a payment's confirmation, which core/payments will send: the tests send it as it will.

There is no HTTP layer yet (row 3.11): "end to end" means from the use case a route will call,
down to the database and back.

## Running it

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test core-onboarding-journey
```

Without the database the journey is skipped, except in CI, where a missing database fails.
