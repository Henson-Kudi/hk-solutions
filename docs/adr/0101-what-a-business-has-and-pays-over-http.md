# ADR 0101: What a business has and pays, over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson asked for entitlements and billing in two parts, reading first. The points
  marked _proposed_ are defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0045 (entitlements), ADR 0048 (charges and credit), ADR 0049 (price books),
  ADR 0098 (choosing the first products).

## Context

A business chooses its products while it is set up, and could not see afterwards what it has, until
when, or what it owes. Core knew all of it, with no route to it.

## Decision

- **Three routes, which only read:**

  | Route                | Needs          | What                                                 |
  | -------------------- | -------------- | ---------------------------------------------------- |
  | `GET /entitlements`  | being a member | Where each product stands, and when that changes     |
  | `GET /billing`       | `billing:view` | The subscription, what is owed, the credit, the past |
  | `GET /billing/quote` | `billing:view` | What a choice of products would cost                 |

- **Every member may see where the products stand** _(proposed)_. They work in them, and an app has
  to say why one became read-only. It carries no price.
- **A quote is asked with GET**, `?products=sales,pos&cycle=monthly`: it writes nothing, so it needs
  no `Idempotency-Key`. Core counts the usage itself. The prices are those the business is on, or
  its country's current ones before it has a subscription.
- **No route says that a charge was paid.** Only core/payments will tell billing that (plan phase
  7). A route for it would let whoever reached it give themselves a subscription.
- **The price book is not shown**, neither its id nor its version: a charge carries the quote it was
  made from, line by line.

## Consequences

- A charge whose time has passed may still read `OPEN` until the scheduler looks at it (ADR 0077).
  An app compares `expiresAt` with the time.
- A product paid for during its trial stays `TRIAL`, with the trial's end, until the paid period
  starts (ADR 0047). An app that warns of an ending trial reads the subscription's `period` too.
- The charges and the credit's lines are not paged: a business gets about one charge a month.
- Changing the subscription is the next part. Cancelling it will need a step-up, as agreed with
  Henson.
- `/billing` and `/entitlements` are new prefixes: the gateway is deployed with core.
