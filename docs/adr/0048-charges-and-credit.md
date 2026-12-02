# ADR 0048: Charges, payments and credit

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0046 (pricing), ADR 0047 (subscriptions), plan section 11.4 and rows 3.9 and 7.1

## Context

The third part of core/billing, and a money path. ADR 0047 says what a payment gives. This part says
what a business owes at any moment, and what happens to the money HK receives.

Subscription billing is normally "invoice first": a fixed amount is issued for a named thing, the
customer pays that amount, and the payment settles it. That suits mobile money, which most of
Cameroon pays with: the customer approves one exact amount on their phone, and the confirmation may
reach HK minutes later, or twice.

BizTrack never collected a subscription payment.

## Decision

### A charge is issued first, and paid as issued (decided by Henson)

A **charge** is a fixed amount for one thing: a first period, a renewal, a restart, or something
added mid-period.

- **The amount is fixed when the charge is issued.** What changes afterwards (two more users) is
  charged separately, for the days left (ADR 0047). An issued amount never changes.
- **A charge uses the business's credit first.** What remains is what is due. When credit covers it
  all, or there is nothing to collect, the charge is paid at once.

### When a renewal charge is issued, and who starts the payment (decided by Henson)

- **A renewal charge is issued before the period ends**: 7 days by default, HK's setting. The
  business is reminded.
- **Mobile money:** the business pays it themselves. A mobile-money payment cannot be taken without
  the customer approving it on their phone.
- **A saved card:** HK charges it on the day. The charge records this as its `collection`, `manual`
  or `automatic`. Taking the money is core/payments (plan row 7.1).

### Until when a charge can be paid

| Charge                    | Open until                                                             |
| ------------------------- | ---------------------------------------------------------------------- |
| a renewal                 | the grace ends: after it, a payment would be a restart, at other terms |
| an addition               | the period it adds to ends                                             |
| a first period, a restart | 7 days after it is issued (HK's setting)                               |

### What a payment does (decided by Henson)

A payment settles a charge only when all three hold:

- the charge is open;
- the money was received before the charge expired;
- it is **exactly** what is due.

Then the charge is paid, and what it is for is given.

- **"Received" is when the provider says the money arrived**, not when HK learnt of it. A
  confirmation that arrives late for money received in time settles the charge.
- **Anything else becomes credit, whole:**
  - received after the charge expired, with the credit the charge had used given back;
  - less or more than what is due. **There are no part payments.** The charge stays open and can
    still be paid in full;
  - the charge was already paid, expired or cancelled. Nothing is ever paid twice.
- **Credit is never lost, and never applied to other terms on its own.** A new charge is issued at
  today's terms, the credit is used towards it, and the business pays the difference. HK's staff
  can refund credit on request.
- **A payment in another currency is refused.** Nothing is converted here.

### A charge that ends unpaid

A charge that expires, or is cancelled, gives back the credit it had used, once.

### The rule under all of it

Money is never made and never lost: what comes in (a payment, credit already used) always equals
what it becomes (a paid charge, credit). The property tests check exactly this on generated charges
and payments.

## Consequences

- **Tests first.** The contract (`charges.ts`) and its tests merge before the code. Each test is
  `it.failing`; the implementation PR turns each into `it` and changes nothing else in it. The tests
  were checked against a scratch implementation kept outside the repository.
- **Credit is a balance per business and currency.** These functions say how it changes. Storing
  it, with a line for every change, is the use cases'.
- **Refunding credit** needs core/payments. Until then a refund is a staff task outside HK.
- **Duplicate confirmations** of one payment are told apart by the payment's id in the use case, so
  one payment is never counted twice. A second, different payment for a paid charge becomes credit.
- **Next:** the implementation, then the use cases that store price books, subscriptions, charges
  and credit, and write entitlement claims when a charge is paid.
