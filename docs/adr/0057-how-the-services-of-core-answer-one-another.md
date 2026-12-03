# ADR 0057: How the services of core answer one another

- **Status:** Partly superseded by 0059
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0024 (accounts and businesses), ADR 0027 (the chart of accounts), ADR 0029
  (the ledger), ADR 0045 (entitlements), ADR 0049 (starting a subscription), ADR 0055
  (onboarding), ADR 0056 (entitlements inside another service's unit of work), plan rows 3.10
  and 3.11

## Context

Each service of core says what it needs from the others as a port: the chart and the ledger ask
a `BusinessGate`, billing asks a `TrialStarter`, and so on. Until now every port was answered by
a stand-in in a test, and no code answered one with the real service. ADR 0056 records what that
hid.

The journey from sign-up to a business on trial (row 3.10) needs the real answers. This ADR says
where they live and what the ones written now decide.

## Decision

### The service that answers writes the answer

- **An answer lives in the application lib of the service that gives it**, with the shape of the
  port it answers. The ledger already does this for the chart (`createAccountLedger`).
- **It is plain code, with no framework**, so the server, the desktop and the phone are put
  together from the same pieces.
- **The answering lib does not import the asking one.** The shapes match by structure. Where the
  server is put together is the one place that names both.
- **An answer opens no unit of work for a business that already has one open.** It runs in the
  asker's, so what both write is saved together or not at all.

### The answers written now

| Asked by              | Port                                 | Answered by                                           |
| --------------------- | ------------------------------------ | ----------------------------------------------------- |
| the chart, the ledger | `BusinessGate`                       | tenancy: `createBusinessGate`                         |
| billing               | `BusinessProfiles`                   | tenancy: `createBusinessProfiles`                     |
| billing               | `TrialStarter`, `SubscriptionClaims` | entitlements: `createBillingEntitlements`             |
| identity              | `ProductEntitlements`                | entitlements: the service itself                      |
| the ledger            | `ChartReader`                        | the chart: `createChartReader`                        |
| the chart             | `ChartProfiles`                      | the chart: `createPackChartProfiles`, from the pack   |
| the ledger            | `LedgerProfiles`                     | the ledger: `createPackLedgerProfiles`, from the pack |

### A business with nothing to try is given no trial, and keeps its subscription

- **Billing starts a trial of each product with the subscription** (ADR 0049). For a product the
  business tried before, or already has (a grant, say), no trial starts and nothing is written.
  The subscription is still saved, with that product on it.
- **Any other refusal undoes the subscription**: a product that needs another the business would
  not have, a value that is not valid.
- **Whether a product was tried is looked up, not learnt from a refusal.** When two requests
  start the same trial at once, the database refuses the second one's row, and that ends its
  transaction. The second request fails as a whole with a conflict, and finds everything done
  when it is asked again. A test on PostgreSQL forces that overlap.

### The chart's and the ledger's profiles come from the country pack

- **The chart's template is the pack's first.** The roles a chart must hold are the pack's for
  `core`, and for each product the business can use at that moment.
- **The ledger keeps the books in the business's own currency**, by the pack's posting rules.
- **Not stored yet, so fixed here:** there is no lock date, and a posting dated in a closed
  period is not moved to the next open one.

### The journey is tested with nothing standing in for a service

- **A lib of tests only** (`core/onboarding/journey`), like the ledger's golden files: the real
  services, each country's real pack, one PostgreSQL database.
- **It is where a claim one service makes about another is checked** (ADR 0056's lesson).

## Consequences

- Row 3.11 puts the server together from these answers. Its Nest modules add no logic of their
  own.
- **Still answered by a stand-in or not at all**, for row 3.11 and the rows that need them:
  - what a business uses of each meter (`UsageReader`): no product counts yet;
  - HK's billing settings (`BillingPolicyReader`), read while charging;
  - the ledger's `today` (ADR 0053). It is a plain function with no business in it, so one
    ledger shared by every business cannot answer it per time zone. It has to become part of
    the ledger's profile, which is read per business. That changes the ledger's contract, so
    its tests come first.
- A business cannot choose between a pack's templates yet (Cameroon has two): it gets the first.
- The roles a chart must hold are checked when the chart is made. Switching a product on later
  does not check them again yet.

## Alternatives considered

- **Write the answers in the server's Nest modules.** Rejected: they hold decisions (what
  "nothing to try" means, which roles a chart needs), the desktop and the phone need the same
  ones, and code in a module is tested only once the server exists.
- **One lib that puts all of core together.** Rejected for now: each answer uses its own
  service's storage and rules, and belongs beside them. A lib that only assembles may still come
  with row 3.11.
- **Let the refusal say there is nothing to try.** Rejected: the same refusal comes from the
  database when two requests collide, after the transaction is already lost. Carrying on then
  failed later with a raw database error.
