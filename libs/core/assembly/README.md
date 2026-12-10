# @hk/core/assembly

Core, put together for a server (ADR 0057, ADR 0064).

Each service of core says what it needs from the others as a port. The service that can answer
writes the answer in its own lib. `assembleCore` is the one place that names both sides: it makes
each service over PostgreSQL and hands it its answers.

```ts
const core = assembleCore({
  database, // one Database for every service
  tables: coreTables(pgSchema(CORE_SCHEMA)),
  packs: createPackRegistry([cmPack, aePack]),
  clock,
  newId,
  identity: { otpSecret, appName: 'HK' },
  senders: { sms, email },
  billingSettings: { priceMoveNoticeDays: 30, renewalLeadDays: 7, chargeValidDays: 7 },
});
await core.onboarding.startBusiness({ … });
```

## The rule of this lib

**Nothing here decides anything.** If a line would hold a rule of the business ("a trial is not
given twice", "which roles a chart needs"), it belongs in the lib of the service that owns it, where
the desktop and the phone get it too. This lib only chooses which piece goes where.

## What is in it

Identity (accounts, sessions, access), tenancy (businesses, locations), the chart of accounts, the ledger,
entitlements, billing (subscriptions, charging, what a business uses) and onboarding.

## What is not in it yet

Each comes with the routes that need it (plan row 3.11), because each still lacks an answer that
nobody has written:

- **contacts, the catalog, documents**: their questions to the other services (`ContactChart`,
  `CatalogUsage`, `NumberingProfiles`, …) are only answered by stand-ins in tests;
- **the audit trail of the other services**: identity writes to it (an account's own trail for
  sign-ups and sign-ins, the business's for roles and memberships, ADR 0023); the chart, the
  ledger, tenancy, billing and the rest do not have the piece that writes to it yet, and it is
  owed before any deployment (ADR 0064);
- **the rest of identity** (passkeys, invitations, the PIN), **tenancy's settings, the
  ledger's opening balances and reports, changes to a subscription, files**: they need no new
  answer, and join with their routes so that each is tested where it is first used.

## Who may import it

An app of core, and a lib of tests. It has no layer tag, so no `domain`, `application` or
`infra-pg` lib can import it: the lint rules refuse.

## Its test is the journey

This lib has no tests of its own. `core/onboarding/journey` runs sign-up to a paid period on the
core this lib makes, on PostgreSQL, for Cameroon and the UAE. A second file there checks that what
a deployment decides (the key of the one-time codes, password hashing, the name in a message)
reaches the services:

```sh
pnpm infra:up
HK_TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54320/hk pnpm nx test core-onboarding-journey
```

`core.parts` holds what billing and charging were made from. It is there for that test, which
makes each of them again with one piece that fails. Nothing else reads it.
