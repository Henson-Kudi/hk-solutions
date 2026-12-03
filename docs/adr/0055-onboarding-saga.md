# ADR 0055: Onboarding: from a person who signed up to a business on trial

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0024 (accounts and businesses), ADR 0027 (the chart of accounts), ADR 0045
  (entitlements), ADR 0049 (starting a subscription), ADR 0053 (fiscal years opened by postings),
  ADR 0054 (a business's time zone), plan section 8.1 and row 3.10

## Context

Everything a new business needs already exists as a use case of its own: tenancy creates the
business, the chart of accounts gives it its chart, the ledger opens a fiscal year, billing
starts its subscription and with it its trials. Nothing chains them, and nothing opens the first
fiscal year. A request can also fail between two of them, on a phone with a poor connection.

BizTrack, read for its flow: sign-up, a three-step business wizard (identity, contact, fiscal
details), then a plan picker that activated the business. A half-set-up business was locked to
everyone but its owner. We keep that shape and that lock (ADR 0024).

## Decision

### A saga of three steps, which does nothing itself

- **`business`:** the business exists. Tenancy's `createBusiness`, unchanged: its identity, its
  account, its main branch, in status `SETUP`.
- **`books`:** its chart of accounts, its first fiscal year, then tenancy's `chart` step.
- **`products`:** its subscription and trials (`startSubscription`), then tenancy's `products`
  step.
- **Onboarding owns no rule and no table.** It asks tenancy, the chart, the ledger and billing,
  and each keeps its own rules, permissions and audit trail.
- **The last two steps may be done in either order.** The business opens to its team when both
  are done, which tenancy decides (ADR 0024).

### Each part is done only when it is not there yet

- **Before each part, the saga looks:** is there a chart, a fiscal year, a subscription, is the
  step marked? It does what is missing and nothing else.
- **A step that failed half-way is finished by asking for it again.** If the chart was created
  and the request died before the year was opened, the second request opens the year and marks
  the step; it does not create the chart again.
- **A step asked for twice does nothing the second time.**
- **What a business has, it keeps.** Asked for books with another chart, or for products with
  another selection, onboarding leaves what is there. Changing products is billing's (ADR 0051);
  changing the chart is the chart's.
- **Where a business is can always be asked**: each step, whether it is done, and which of its
  parts are there.
- **Creating the business is the one step that cannot tell it was asked for twice.** The route
  that calls it is idempotent, as every route that writes is.

### The first fiscal year is the one that holds today

- **Decided by Henson.** With a January start and a sign-up in March 2027, the first year is
  January to December 2027. With a July start, July 2026 to June 2027.
- **Today is the business's own day**, in its time zone (ADR 0054). At 23:30 UTC on 31 December,
  a business in Douala is already in the new year.
- **Later years open by themselves** when a posting needs them (ADR 0053). An earlier year, for a
  business bringing in last year's records, is added by hand.

### The trial starts when the products are chosen

Billing starts the trials with the subscription (ADR 0049). Nothing after that step is needed
for the business to work, so nothing after it delays the trial.

### Only the owner sets a business up

Whatever permissions someone else holds. Tenancy already refuses anyone else while the business
is in `SETUP`; onboarding refuses them afterwards too, since its steps are the owner's choices.

### Nothing here works offline

Every use case declares `offline: false`. What is done and what is next (`progressOf`) is a pure
function, so a device shows the checklist from what it last synced.

## Consequences

- Opening balances and inviting the team are not steps of the saga. They are optional, can be
  done at any time, and have use cases of their own: the opening balance sheet (ADR 0035) is the
  next piece of this row; invitations exist (ADR 0021).
- Each step is several units of work, one per service. That is why each part is checked before
  it is done, instead of relying on one transaction.
- The accounting basis and the rest of the business's identity are set when it is created, and
  may still change during set-up (ADR 0024, ADR 0054).

## Alternatives considered

- **One transaction around a whole step.** Rejected: the services each open their own unit of
  work, and a step that can be repeated safely is needed anyway, because the answer to a request
  can be lost after its transaction commits.
- **A table of onboarding progress.** Rejected: it would be a second record of facts the services
  already hold, and could disagree with them.
- **Open the first fiscal year with the first posting.** Rejected: ADR 0053 never opens the first
  year, since its start is the business's choice; onboarding is where that choice is known.
