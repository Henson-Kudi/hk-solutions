# ADR 0103: Changing a subscription over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson chose a step-up for cancelling only. The points marked _proposed_ are
  defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0051 and ADR 0102 (changing a subscription), ADR 0023 (the audit trail), ADR
  0077 (renewals), ADR 0086 (step-up), ADR 0101 (what a business has and pays, over HTTP)

## Context

A business could see its subscription over HTTP and not change it. Billing's use cases also took an
audit trail that nothing connected: no change to a subscription, a charge or a payment was recorded.

## Decision

- **Six routes**, each needing `billing:manage`, the owner's alone by default, and an
  `Idempotency-Key`:

  | Route                           | What                                                       |
  | ------------------------------- | ---------------------------------------------------------- |
  | `POST /billing/charges`         | The charge for the next period: the open one, or a new one |
  | `POST /billing/products`        | Adds products                                              |
  | `POST /billing/products/remove` | Drops products when the period ends                        |
  | `PUT /billing/cycle`            | Monthly or yearly, from the next period                    |
  | `POST /billing/cancel`          | Not renewed. **Needs a step-up**                           |
  | `POST /billing/resume`          | Undoes a cancellation                                      |

- **A step-up for cancelling only.** Everyone in the business works in what it ends. The others are
  undone by the opposite change, and none takes money by itself. Its summary says until what day the
  subscription stays, in the business's time zone.
- **A change answers with the subscription and what there is to pay**: the charge for what was
  added, and the next period's charge when it had to be made again.
- **`collection` is not asked for.** Every charge is `manual` until cards are saved (plan phase 7).
- **Asking for a charge names who asked.** `issuePeriodCharge` takes the person, checks
  `billing:manage`, and records them. Without one, HK's scheduler or billing itself asked.
- **Billing's events go in the business's audit trail**, from core and from core's worker alike:
  the subscription, its changes with who made them and the step-up, the charges and the payments.
  Never an amount.
- **What entitlements writes is not recorded again** _(proposed)_. Trials and paid claims follow
  from those events. Grants by HK's staff are recorded with the staff tools.
- **A price book's publication goes in no business's trail.** It belongs to none, and the book is
  kept at each version and never changed.

## Consequences

- **After a cancelled period ends, the products go through the grace and the read-only days** like
  any unpaid ones (ADR 0045): seven more days of full use, at HK's setting. ADR 0047 says only that
  everything stays until the period ends. Left as it is, for Henson to decide.
- **`movePrices` records HK's staff member as if a person of the business.** It has no route. The
  trail needs an actor of its own for staff before it gets one.
- **The scheduler and an owner may, rarely, wait on each other's locks** when both act on one
  business at the same instant. PostgreSQL then stops one of them, which writes nothing: the
  scheduler looks again when its lease ends, and the owner asks again. This was so before the trail,
  which adds one more lock.
- The routes are under `/billing`, which the gateway already forwards. The step-up's action is in
  `@hk/contracts/core-api`.
