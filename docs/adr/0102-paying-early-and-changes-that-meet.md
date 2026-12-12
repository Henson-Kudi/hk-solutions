# ADR 0102: Paying early, and changes to a subscription that meet

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson, on 2026-12-12
- **Relates to:** ADR 0045 (entitlements), ADR 0047 (subscriptions), ADR 0048 (charges and credit),
  ADR 0050 (charges and payments), ADR 0077 (renewals)
- **Supersedes in part:** ADR 0051: until when an added product's charge can be paid

## Context

Three faults were found while preparing the routes that change a subscription. None has touched a
business: no payment can be taken yet.

- **Paying a renewal early took access away.** A renewal can be paid from its lead days. Its period
  starts when the running one ends (ADR 0047), and the product's one claim was given that period's
  start. From the payment until then, the product had no claim that had begun.
- **An added product could be had for a whole period at the price of a few days.** Its charge is for
  the days left of the running period. With the renewal paid first, paying that charge gave the
  product for the next period: for 533 francs in place of 8 000 in the tests, and for a year on a
  yearly subscription.
- **Changes that met could undo each other.** The use cases read the subscription and its charges,
  then write in another unit of work. An addition replaced one asked for meanwhile, without its
  products. An addition, or a period's charge, was issued on a subscription cancelled meanwhile.

## Decision

**1. Paying early extends what the business has.** A claim still running when its next period is
written, with no gap between the two, keeps its start and takes the new end. With a gap, as after a
restart, it takes the new start: nothing is given for the days between.

**2. Paying for the next period cancels an open addition.** Whether the payment is money or credit:

- the addition is cancelled in the same unit of work, and the credit it had used is given back;
- a payment on its way for it becomes credit (ADR 0048);
- the owner adds the product again, and is charged for the period now paid for. Added before that
  period starts, it costs the whole period and is given from its start.

The same when products are added with so little of the period left that they cost nothing: they are
given at once, with those of the open addition, which is cancelled. Paid afterwards, it would have
taken the others away.

**3. A change holds only if what it read still stands.** Inside its unit of work, once it holds the
business's note (ADR 0077), which lets one change of a business through at a time:

- **adding products** reads the subscription and the open addition again. If either changed, it is
  refused with `BILLING_CHANGED_MEANWHILE`, and nothing is written;
- **issuing a period's charge** does the same with the subscription, unless a charge is open
  already, which it returns as before.

The person asks again and sees how things now stand. The other changes save the subscription at the
version they read, so they were refused already.

**4. Tests first.** This ADR comes with its failure-path tests, marked `it.failing`. The next PR
builds the three points and turns each into `it`, changing nothing else in them.

## Alternatives considered

- **Let the addition be paid for the old days only.** The owner would not have to add the product
  again. But one subscription would hold products that end on different days, in its claims, its
  charges and its renewal.
- **Keep two claims, one for each period.** A claim per product is what ADR 0045 settled and the
  database enforces. Two would have to be read together everywhere, for the same answer.
- **Try again in place of refusing.** The person would be charged for a selection they did not see.

## Consequences

- An app shows `BILLING_CHANGED_MEANWHILE` (409) as "this changed meanwhile", and loads it again.
- From an early payment until the next period starts, a product includes what the next period
  includes.
