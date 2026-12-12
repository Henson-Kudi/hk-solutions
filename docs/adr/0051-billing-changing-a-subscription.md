# ADR 0051: Billing's use cases: changing a subscription

- **Status:** Partly superseded by 0102
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0047 (subscriptions), ADR 0048 (charges and credit),
  ADR 0050 (charges and payments), plan section 11.4 and row 3.9

## Context

This is the third of billing's three parts: an owner adding and removing products, switching
between monthly and yearly, cancelling and resuming, and HK moving a business to new prices. ADR
0047 fixed what each change means as pure functions (removals and cycle switches wait for the
next period; additions are charged for the days left; a cancelled subscription keeps its period).
This ADR decides what the use cases do around them, and three questions ADR 0047 left open.

BizTrack gives no precedent: its upgrade route was free and unguarded.

## Decision

### A product added during a paid period is given when it is paid

- **Decided by Henson.** An `addition` charge is issued for the days left of the period. The
  business gets the product when that charge is paid, not before.
- **The charge can be paid until the period ends.** Unpaid, it expires and nothing changed.
- **Paid, the product is given for the rest of the period**: the subscription gets it, the period
  does not move, and the entitlement claims are written again for that period.
- **It uses credit first.** Covered in full, it is paid at once and the product is given at once.
- **When the days left cost nothing, the product is given at once with no charge.** That is the
  case for a product that was to be removed and is asked for again.
- **No trial during a paid period.** A paying business that adds a product pays for it.
- **Reason:** most customers pay by mobile money, which they approve on their phone. There is no
  card to charge afterwards, so giving first would mean unpaid use and a rule for taking a product
  away. One behaviour for every payment method is also simpler to explain.

### A product added with no paid period running joins the subscription at once

- **During the trial:** it joins the subscription and gets a trial for the whole days the trial
  has left, counted up, so that every trial ends together. A product tried before gets none (ADR
  0045).
- **After the period has ended:** it joins the subscription and is on the next charge. Nothing is
  given for a period that has ended.

### Using more is charged at the next renewal

- **Decided by Henson.** Going past what is included is never refused (ADR 0045) and is not
  charged during the period. The next period's charge counts what the business uses when it is
  issued (ADR 0050).
- **An addition charge prices the products only**: the same usage on both sides.
- **Reason:** many small charges in a period are more for an owner to follow than they are worth.
  HK gives away the extras for the days left of one period.

### The open charge for a period is replaced when what it is for changes

- **Decided by Henson.** When products are added or removed, or the cycle is switched, while the
  charge for the next period is open, that charge is cancelled, the credit it had used is given
  back, and a new one is issued with what the business now chose.
- **The cancelling is in the unit of work that saves the change.** The new charge is issued after
  it. Should issuing fail, no charge is open, and the next request for one issues it. There is no
  state in which an open charge disagrees with the subscription.
- **The new charge keeps who starts its payment** (manual or automatic).
- **A payment on its way for the cancelled charge becomes credit** (ADR 0048), and the new charge
  uses it.
- **An addition paid while a renewal is open replaces the renewal too**, so that the next period
  includes the product.
- **A change that changes nothing replaces nothing.**

### An addition and a period's charge can both be open

- **At most one of each.** Adding again while an addition is open cancels it and issues one for
  its products and the new ones together.
- **Issuing the charge for a period never returns an addition.**
- **The sweep expires both.**

### Cancelling and resuming

- **Cancelling cancels both open charges** and gives their credit back. Nothing is issued again.
  A payment that arrives afterwards becomes credit (this settles the question ADR 0050 left).
- **Resuming undoes the cancellation and issues nothing.** The next charge is issued when it is
  due or asked for.
- **Nothing can be added to a cancelled subscription.**

### HK moving a business to new prices

- **Needs the staff permission `platform:billing.price_books`.**
- **The notice and the books are checked by `planPriceMove`** (ADR 0047).
- **No charge is replaced.** An open charge is paid as issued, and the move waits for the renewal
  after it (ADR 0050).

### Who, and what is recorded

- **Every change by the business needs `billing:manage`**, the owner's alone by default.
- **Each change is audited** with who made it and what was chosen, never an amount.

### Nothing here works offline

Every use case declares `offline: false`.

## Consequences

- PostgreSQL storage must allow one open charge for a period and one open addition per business,
  and no more.
- The app must show an addition as "pay to turn on", and say that extra usage is on the next
  invoice.
- Moving every business on a book at once is a loop over `movePrices`, for HK's admin (later).

## Alternatives considered

- **Give an added product at once and charge afterwards.** Rejected by Henson: unpaid use, and two
  behaviours for cards and mobile money.
- **Charge extra usage for the days left as soon as it goes up.** Rejected by Henson: many small
  charges.
- **Keep the open charge and let the change wait a period**, or **refuse changes while a charge is
  open.** Rejected by Henson: the owner should see one charge that matches what they chose.
