# ADR 0050: Billing's use cases: a charge for a period, and what a payment does

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0047 (subscriptions), ADR 0048 (charges and credit),
  ADR 0049 (price books and starting), plan section 11.4 and row 3.9

## Context

This is the second of billing's three parts: it stores charges, credit and payments, and connects
a confirmed payment to access. ADR 0048 fixed the rules of a charge as pure functions; they are
not repeated here. The third part is changes (products, cycle, cancelling, price moves).

This is the step where money becomes access, so two failures matter most: a payment counted
twice, and money taken with no access given.

## Decision

### A charge carries its terms

- **When a charge is issued, what paying it gives is stored with it:** the price book, the
  products, the cycle, what the business used, and the quote.
- **A payment applies those terms and works nothing out again.** The amount paid and the thing
  bought cannot drift apart between issuing and paying (ADR 0048: a charge is paid as issued).
- **Only how a charge stands is ever saved again**: its status, and when it was paid.
- **A business has at most one open charge for a period.** Asking again returns it.

### Which charge is issued

- **What the business had ended at its period's end, or at its trial's end when it never paid.**
- **Issued before that end plus the grace, the charge is a renewal**, for a first payment after a
  trial too. It can be paid until the grace ends, and its period starts where the last one, or the
  trial, ended. A business that pays early loses no trial day.
- **Issued after the grace, it is a restart; with neither a period nor a trial, a first.** Both are
  priced from the current book, the tenant's own when it has one, and can be paid for
  `chargeValidDays`. The period starts when the money is received (ADR 0047, decided by Henson: a
  late return pays today's prices).
- **A renewal of a paid period is not issued before its lead days.** A first payment during a
  trial may be made at any time.
- **An open charge whose time has passed is expired first**, and a new one issued.

### Credit is a list of lines

- **Every change to a business's credit is a line** with its reason: a payment that was credited,
  credit applied to a charge, credit returned by a charge that expired.
- **The balance is the sum of the lines, per currency, and never goes below zero.**
- **A charge uses credit first.** Covered in full, it is paid at once and gives its period at once.
- **A late payment for a charge that had used credit writes two lines:** the credit returned, and
  the payment credited. The history says what each amount was.

### A payment is counted once

- **A confirmation names the payment's id from core/payments.** A second confirmation of the same
  payment returns what the first did and does nothing.
- **The same id for another charge, amount or currency is refused.** It would be another payment.
- **A second, different payment for a charge already paid becomes credit** (ADR 0048).

### Money and access are written together

- **One unit of work holds everything a payment causes:** the charge, the subscription's terms and
  new period, the entitlement claims for `core` and each product (ADR 0045), the credit line, and
  the payment's record.
- **When any part fails, none is kept**, the payment is not recorded, and the same confirmation
  can be sent again. There is no state in which the money is counted and the access is missing.
- **core/entitlements writes its claims inside billing's unit of work.** The two are libraries of
  one service (core) with one database, so no event is needed between them.

### What was asked after a charge was issued

- **It waits.** A removal, a switch of cycle or a price move asked after the charge was issued
  stays pending for the following period.
- **A change that was already on the charge is done**, and is no longer pending.
- **Paying an open charge continues the subscription**, even when it was cancelled after the
  charge was issued. Cancelling (part 3) cancels the open charge, so a payment that arrives after
  it becomes credit.

### Who does what

- **Issuing, confirming and sweeping are the system's**: the scheduler, core/payments, and the app
  on the owner's behalf through a handler that checks `billing:manage`. They take no actor.
- **The account** (subscription, open charge, credit, history) needs `billing:view`.
- **Charges and payments are audited** with their kind and outcome, never an amount.

### Nothing here works offline

Every use case declares `offline: false`.

## Consequences

- PostgreSQL storage must make a payment's id unique per business, and the open charge unique per
  business. Two confirmations racing each other then end as one payment and one refusal that
  becomes a replay when it is sent again.
- Part 3 must cancel the open charge when a business cancels, and decide what adding a product
  does to an open charge.
- The scheduler that issues renewals, and the handler core/payments calls, come with the wiring
  (row 3.11).

## Alternatives considered

- **Work the terms out again when the payment arrives.** Rejected: usage or prices could have
  changed, and the amount paid would no longer match what was bought.
- **Write the claims from an outbox event after the payment is recorded.** Rejected for now: both
  are in core's database, and one transaction removes the window in which money is counted and
  access is missing. An event is right if entitlements ever moves to another service.
- **One credit line for a late payment plus its returned credit.** Rejected: the history would
  call returned credit a payment.
