# ADR 0045: Entitlements

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** plan sections 11.2 to 11.4 and row 3.9, `@hk/contracts/product-manifest`,
  core/identity's `ProductEntitlements` port

## Context

A business enables any set of products that satisfies the dependency graph. Something must say, for
every request, which products a business may use and how much of each is included. Henson's model:
the price book is what is on offer; the subscription is what the business chose; billing collects
money; and **entitlements, written by subscriptions, trials and grants, are the only thing access
checks read.**

BizTrack, read for its flows:

- **Four fixed plans**, with a free one to fall back to.
- **No grace:** a paid period's end dropped the business to Free.
- **A business an admin set active never expired**, because nothing set an end date.
- **Quotas were a hard stop**, counted and then inserted with no lock, and they rejected records made
  offline.
- **Overrides** switched single features, could be permanent, could not raise a quota, and were
  deleted when revoked.
- **The desktop never checked whether its saved plan had expired.**

## Decision

### Claims, one per source

A **claim** says one source gives a business one product for a time, and how much of each meter it
includes. The three sources:

| Source       | Written by             | Rule                                              |
| ------------ | ---------------------- | ------------------------------------------------- |
| SUBSCRIPTION | billing                | one claim per product; renewing changes its terms |
| TRIAL        | onboarding and billing | one per product, per business, ever               |
| GRANT        | HK's staff             | a reason and an end date; as many as given        |

The plan's table had one row per business and product. Claims are kept per source instead, and
combined when read, so:

- a subscription that lapses cannot erase a grant;
- a grant can add to what a subscription includes;
- the history of what a business had, and why, is never overwritten.

`core` is always on and needs no claim. A claim on `core` only carries included quantities (users,
branches).

### Where a product stands

Worked out from the claims and the **server's** time when asked, never from a device's clock or a
job that might not run:

| From                 | Standing        | Use                             |
| -------------------- | --------------- | ------------------------------- |
| start to end         | TRIAL or ACTIVE | full                            |
| end + the grace days | OVERDUE         | full, with warnings             |
| then + 90 days       | READ_ONLY       | see and export, change nothing  |
| after                | ARCHIVED        | not offered; nothing is deleted |

- **A product takes the best standing among its claims.**
- **A claim taken back gives nothing from that moment**, with no grace.
- **Every claim has an end**, so nothing lasts for ever by accident.

### The grace is HK's to set (decided by Henson)

- **7 days by default.** HK's staff may change it at any time, from 0 to 90 days, to test what
  works. The read-only period (90 days, up to 730) is set the same way.
- **One policy for the whole platform**, kept in one row with a version, and audited with the value
  before.
- **A change applies at once to every business**, because standing is computed when asked.

### Renewal counts from the old period's end (decided by Henson)

Billing sets a subscription's period. A business that pays on its fifth overdue day gets a period
that began when the old one ended: the overdue days are consumed, not given free. Entitlements only
store the period billing gives them. The rule is billing's to apply, and is recorded here because it
is why a claim's period can start in the past.

### Going past what is included is charged, never refused (decided by Henson)

- **A claim includes a quantity per meter**: 5 users, 2 warehouses.
- **Using more is always allowed.** `usage` answers how many are extra, and billing charges each one.
  The pricing page must say so plainly.
- **A hard stop was rejected:** it forces an upgrade on a customer who wants one or two more.
- **How much is included:** the largest of what the subscription and the trial include, plus
  everything grants add, counted over the claims still usable.
- **A meter no claim mentions is not counted.**
- **Nothing made offline is ever rejected for a limit.**

### Trials (decided by Henson)

- **Once per product, per business, ever.** The database enforces it, and a trial taken back still
  counts.
- **Not for a product the business already has.**
- **After a trial ends:** the same grace and read-only steps as an unpaid subscription.
- **Its length and what it includes** come from the country's price book, through billing.

### Grants (decided by Henson)

- **By HK's staff only**, with the staff permission `platform:entitlements.grant`.
- **A written reason** (10 to 500 characters) and **an end within a year** are required. A grant can
  be given again.
- **It may add a product or raise what is included.**
- **Taking one back stops it at once and keeps it in the history.** Staff take back grants only; a
  subscription is billing's.

### The dependency graph holds

A trial, a grant or a subscription is refused when the business would hold a product without one it
needs (`ENTITLEMENTS_REQUIREMENT_MISSING`).

### The gate

`assertAccess(scope, product, mode)` is the one check the gateway and every service call:

- **`PRODUCT_NOT_ENABLED`** (HTTP 402): never had, or archived.
- **`PRODUCT_READ_ONLY`** (HTTP 402): a write to a read-only product. Reads pass.

`enabledProducts` gives the fully usable products, which is what core/identity's permission
resolver and the feature flags already ask for.

## Consequences

- **Three new libs:** `core/entitlements/{domain,application,infra-pg}`.
- **Two tables:** `entitlement_claims`, inside each business, and `entitlement_policy`, the one
  global table: HK's own setting, with no business's data.
- **Reading works offline** (`entitlements`, `assertAccess`, `usage`): a device keeps the last answer.
  How long it may rely on it (7 days with a warning, 30 at most, plan section 6.3) is sync's rule,
  built with sync.
- **Wired with the API (row 3.11):** the gateway's 402, each service's check, and core/identity's
  `ProductEntitlements` port.
- **HK's staff and their permissions** are a platform matter. `platform:entitlements.*` are named
  here and checked from the staff actor the admin gateway provides. The staff directory comes with
  admin-web (row 4.5).
- **Still to decide with billing:** whether existing customers keep their price at renewal, whether
  extras are charged pro rata within a period, and whether extras during a trial are free.
