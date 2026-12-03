# ADR 0052: Billing on PostgreSQL

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0046 to 0051 (billing), ADR 0045 (entitlements), plan section 11.4 and
  row 3.9

## Context

Billing's rules and use cases are complete (ADR 0046 to 0051) and run on in-memory storage. This
ADR decides how they are kept in PostgreSQL. ADR 0050 and ADR 0051 left storage three duties: a
payment is counted once whatever arrives at the same moment; a business has at most one open
charge for a period and one open addition; and money and access are written in one transaction.

## Decision

### Five tables

- **`billing_price_books`**: HK's published books, one row per version, with the whole book kept
  as it was published.
- **`billing_subscriptions`**: one row per business.
- **`billing_charges`**: every charge, with the terms fixed when it was issued.
- **`billing_credit_entries`**: every line of a business's credit.
- **`billing_payments`**: every payment billing was told of, and what it did.

### The price books are the one table outside row-level security

- **They are HK's own price lists**, published for a country and read before any business exists
  (the marketing site's plan builder).
- **A tenant's negotiated book is in the same table.** It is read only by HK's code, in a system
  transaction, never by a tenant's own queries.
- **The other four tables are tenant-scoped** like every business table: tenant columns, a
  row-level security policy, and access through `ScopedRepository`.

### The database itself refuses what must never happen

- **One subscription per business** (a unique rule).
- **One open charge for a period per business, and one open addition** (two partial unique
  rules). Charges that are paid, expired or cancelled are no obstacle.
- **One record per payment id per business** (a unique rule). This is what counts a payment once
  when two confirmations arrive together.
- **A payment and a credit line can only name a charge of their own business** (foreign keys on
  business and charge together).
- **What is due is what is left after the credit**, nothing is negative, a paid charge says when
  and no other does, and a credited payment says why (checks).
- **A price book's columns say what the book says** (a check), since the columns are how it is
  found.
- **A check must not pass on NULL.** Where a missing field would make a comparison NULL, the
  check uses `is not distinct from` or `coalesce`, and a test writes the row with the field
  missing.

### What a refusal means to the use cases

- **A price book's id or version taken:** `BILLING_PRICE_BOOK_EXISTS`.
- **A second subscription:** `BILLING_SUBSCRIPTION_EXISTS`.
- **A second open charge:** `BILLING_CHANGED_MEANWHILE`. Another request issued it first; asking
  again returns the one that is open.
- **A payment's id taken:** `BILLING_FIELD_INVALID`. The other confirmation recorded it; sending it
  again is a replay.
- **A subscription saved from a stale version:** `BILLING_CHANGED_MEANWHILE`.
- **In every case the whole unit of work is rolled back**, so the request that lost changed
  nothing and can be sent again.

### Credit: the balance is the sum of the lines

- **There is no balance column.** ADR 0050 says the balance is the sum of the lines; one source
  cannot disagree with itself.
- **One change at a time to a business's credit in a currency**, by an advisory lock named after
  the business and the currency. Two changes that each fit cannot together take it below zero.
- **"Never below zero" is checked by the repository under that lock**, not by a database
  constraint. A row written by other code, around the repository, is not stopped. The checks on
  each line (its sign matches its reason; never zero) are in the database.
- **Lines are read in the order they were written**: by their time, then by the database's own
  clock at the statement that wrote them (`recorded_at`). Ids would not do: two services write
  lines, each with ids of its own.

### Amounts and documents

- **Amounts are `numeric(20,4)`**, exact, and are read back in the currency's minor units (francs
  with no decimals, dirhams with two), as the domain writes them.
- **Documents are `json`, not `jsonb`**: a price book, a charge's terms, a subscription's pending
  changes. They are kept exactly as written and never searched inside; `jsonb` reorders keys.

### Conformance

- **The PostgreSQL repositories pass the same conformance suites as the in-memory storage**, and
  one test runs a business's whole life through the use cases on both and compares every answer.
- **The credit and payment suites now name charges that exist**, as the use cases always do, so
  that storage may hold a line and a payment to a real charge.

## Consequences

- The subscription's price book is not a foreign key. Books are never deleted, and the use cases
  read the book before they write.
- `renewalLeadDays`, `chargeValidDays` and `priceMoveNoticeDays` have no table yet. They are
  configuration where the services are wired (row 3.11). They get a table when HK wants to change
  them without a deploy, as the grace days have (ADR 0045).
- These are table definitions. The migration that creates them is written with `apps/migrator`
  (row 3.11), and is reviewed there.
- A published book cannot be changed through the store, which has no update. Nothing in the
  database stops other code from changing one.

## Alternatives considered

- **A balance row per business and currency, with a check that it is not negative.** The database
  would then enforce the floor. Rejected: two sources for one number, and a line written without
  its balance update would leave them disagreeing silently.
- **A trigger that refuses a line taking the sum below zero.** It would close the gap named above.
  Not done now: no other table in the system uses triggers, and the repository is the only writer.
  It is the right step if that ever stops being true.
- **`jsonb` with keys sorted before comparing in the conformance kit.** Rejected: it would loosen a
  comparison every storage library relies on, to suit one.
- **No foreign keys from payments and credit to charges**, as the first conformance fixtures
  allowed. Rejected: a payment for a charge that does not exist is never right.
