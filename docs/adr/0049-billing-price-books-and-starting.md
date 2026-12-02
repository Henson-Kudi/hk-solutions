# ADR 0049: Billing's use cases: price books, quotes and starting a subscription

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0046 (pricing), ADR 0047 (subscriptions), plan
  section 11.4 and row 3.9

## Context

ADRs 0046 to 0048 fixed billing's rules as pure functions. This is the first of three parts that
store things and connect them: HK's price books, quotes for the sites and the apps, and a business
choosing its products. The second part is charges and payments. The third is changes.

BizTrack's prices disagreed between its database, its marketing site and its documents, because
each kept its own copy. Its plan edits changed a row in place, with no history.

## Decision

### HK's price books are published, never edited

- **Publishing needs the staff permission** `platform:billing.price_books`.
- **A book is read by `parsePriceBook`** (ADR 0046) and refused as it refuses.
- **Its currency must be one the country's businesses keep their books in**, as the country pack
  says. The pure function could not check this; the use case does.
- **Versions go in order:** 1 for a country's first book, then one more each time. A tenant's
  negotiated books count on their own, from 1.
- **A published book is never changed.** A subscription points at the version it is on (ADR 0047),
  so that version must stay as it was.
- **Publishing is audited**, with the book's country, currency, version and tenant. Its prices are in
  the book itself, which is kept for ever.

### One book answers every quote

- **The book a business starts on:** its tenant's negotiated book when it has one, the country's
  public book otherwise.
- **`quoteFor`**, for anyone: the marketing site's plan builder, priced from the public book.
- **`quote`**, for a business: with what the business uses now, priced from the book its
  subscription is on, or from the current book when it has none.
- **Every surface calls these two**, so they cannot disagree.

### Starting a subscription

- **The owner's to do** (`billing:manage`), once per business.
- **The selection is checked as a quote checks it** (offered, requirements, cycle) before anything
  is written.
- **The subscription starts on the current book, with nothing paid**: no period yet, and anchor day
  1 until its first payment gives it one.
- **Trials start with it**, when the book has trial days: one for `core`, with what the base
  includes, and one for each product, through core/entitlements. A product the business tried
  before gets none (ADR 0045).
- **One unit of work:** when a trial cannot start, no subscription is left behind.
- **The audit records what was chosen, never an amount.**

### Permissions

- **`billing:view`:** the manager and the accountant, by default.
- **`billing:manage`:** nobody but the owner, by default. It commits the business's money.

### Nothing here works offline

A price, a selection and a subscription are decided on the server.

## Consequences

- **A new lib, `core/billing/application`**, with ports for price books, subscriptions, the
  business's country and time zone, usage, and starting trials. It has an in-memory storage and
  conformance suites.
- **Tests first.** The contract (`billing.ts`) and its use-case tests merge before the code. The
  tests were checked against a scratch implementation kept outside the repository; that run caught
  one wrong expectation in a test before it was merged.
- **A business's time zone** comes through `BusinessProfiles`, defaulting to its country's. Recording
  it in core/tenancy is owed with the server wiring (row 3.11).
- **Counting usage** is each product's: `UsageReader` is a port. Until products exist, only core's
  meters (users, branches) can be counted.
- **Next:** charges and payments (issuing a charge, confirming a payment, writing the entitlement
  claims), then the changes, then PostgreSQL.
