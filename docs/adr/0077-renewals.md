# ADR 0077: Renewals: the scheduler, its notes, and a charge changed only while open

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0047 (subscriptions), ADR 0048 (charges and
  credit), ADR 0050 (charges and payments), ADR 0052 (billing on PostgreSQL), ADR 0060 (what
  billing counts), ADR 0072 (the core worker), ADR 0074 (a global note table), plan row 3.11

## Context

ADR 0048 issues a renewal charge before the period ends, 7 days by default, and ADR 0050 leaves
"the scheduler that issues renewals" to the core worker. Billing already has what one business
needs: `issuePeriodCharge` and `sweepCharges` (ADR 0050). Three things are missing.

- **The worker cannot find the businesses that are due.** Every billing table but the price
  books is behind row-level security (ADR 0052), and no global table names every business. The
  file clean-up (ADR 0074) and the audit check (ADR 0075) met the same wall.
- **`issuePeriodCharge` is not safe to call blindly.** After the grace it issues a `restart` at
  current prices, and on a cancelled subscription it refuses. A scheduler must decide first.
- **Expiring a charge and paying it can both happen.** `saveCharge` updates a charge by its id
  alone, and transactions are read committed. When a payment's confirmation and the expiry of the
  same charge run at the same moment, both read it open:
  - one expires it and gives back the credit it had used;
  - the other marks it paid and gives the period.

  The business keeps its credit and gets the period. A late confirmation and the expiry can
  likewise both give the same credit back. Either way, money is created. It can happen today; a
  worker that expires charges makes it likelier.

## Decision

Henson decided points 1, 3, 4, 6 and the margin of point 2 on 2026-12-10; the rest of points 2
and 5 follows from them and from ADRs 0047 to 0050.

**1. A global note table, `billing_renewals`, says when to look at each business.**

- One row per business: its tenant and id, `due_at`, and a `revision`. Global, like
  `file_cleanups` (ADR 0074): the worker reads it outside any business.
- **Every billing use case that changes a business's subscription or charges notes the business,
  due now,** in the same unit of work as the change. An earlier note is kept. Starting a
  subscription, issuing a charge, confirming a payment and every change of ADR 0051 do so.
- **The worker takes the notes that are due,** a batch at a time, each with a lease, as
  `file_cleanups` does. One another worker is taking is skipped.
- **Looking at a business ends by setting its note to the next time it is due,** or removing it
  when nothing is. That is written only if the note was not changed meanwhile, which `revision`
  shows. A change made while the worker looked is kept, and looked at again.
- **A note is only a reminder.** The business's own records, read in its own unit of work, decide
  what is done. A note that is early or extra costs a look and nothing else.

**2. Looking at one business: `renewDue`, in one tenant unit of work.** It reads what lives
outside the business first (the price books, the usage counts, the business's time zone), as
`issuePeriodCharge` does. Then:

- **It expires an open charge only a margin after its expiry,** and gives back the credit it had
  used. The margin is HK's setting, `BILLING_EXPIRY_MARGIN_HOURS` (48 hours in the tests).
  - **Why wait:** a payment received before the expiry can be confirmed later, by a slow provider
    or by row 7.1's reconciliation of `UNKNOWN` payments. An expired charge turns that payment
    into credit (ADR 0048). Past the grace, the business would then pay again as a restart, at
    current prices.
  - **Henson weighed two other answers.** Expiring at once is the harshest on the business. Paying
    a charge even after it expired needs a new money-path rule that takes back credit already
    returned.
  - **Nothing waits on the margin.** Access comes from the paid period and its grace (ADR 0045),
    and money received after the expiry still cannot pay the charge.
  - A confirmation later than the margin still becomes credit.
  - The owner's own `issuePeriodCharge`, and `sweepCharges`, still expire a charge at its expiry,
    as before.
- **It issues the renewal charge when its lead days have begun:**
  - the subscription has a paid period;
  - it is not cancelled;
  - its grace has not ended;
  - no charge for a period is open.

  It is `planRenewal`'s charge, as `issuePeriodCharge` issues it: a price move or a removal that
  is due takes effect there. A renewal that credit covers in full is paid at once, and gives its
  period.

- **It issues nothing else.** A restart after the grace, and the first charge of a trial, are the
  owner's to ask for.
- **It sets the note** to the earliest of:
  - the end of each open charge's margin;
  - the next renewal's issue time.

  It removes the note when there is neither.

**3. In this part: issuing and expiring.** Not in it:

- **reminders to the business:** later, with comms templates;
- **charging a saved card:** core/payments, plan row 7.1. Until then every charge is `manual`.
- **a charge before a trial ends:** not decided.

**4. A charge changes only while it is as it was read.**

- `ChargeRepository.saveCharge(charge, was)` writes only when the stored status is still `was`.
- Otherwise it refuses with `BILLING_CHANGED_MEANWHILE`, and the whole unit of work is undone.
- Saving a charge the business does not have does nothing, as before.
- **Whoever was refused tries again and finds it as it now is.** core/payments sends the
  confirmation again; it is counted once by its payment id. The worker looks again when its lease
  ends.
- **So of a confirmation and an expiry that meet, one wins:**
  - **the charge is paid:** the period is given, and no credit is returned;
  - **or the charge has expired:** its credit is returned once, and the payment, sent again,
    becomes credit.

**5. The worker's run.**

- Every 15 minutes, up to 100 businesses a pass, each with a one-hour lease.
- A renewal is issued at most 15 minutes after its lead days begin.
- An expiry is recorded at most 15 minutes after its margin ends.
- A business that fails is logged and left until its lease ends, so it is tried again about
  hourly. Its work is undone, and one business never stops the others.

**6. The worker reads the same settings as apps/core.** `BILLING_RENEWAL_LEAD_DAYS`,
`BILLING_CHARGE_VALID_DAYS`, `BILLING_PRICE_MOVE_NOTICE_DAYS` and the new
`BILLING_EXPIRY_MARGIN_HOURS` are required environment variables of both apps, read through
`BillingPolicyReader`. They stay configuration, as ADR 0060 says.

**7. Tests first, two PRs.** This PR has the contract:

- this ADR;
- the rules of `nextRenewalCheck`, with a stub that answers `BILLING_RENEWALS_NOT_IMPLEMENTED`;
- the `RenewalNotes` port, its conformance suite and its in-memory version;
- `renewDue`, as a stub that answers the same;
- the `was` argument of `saveCharge`, passed by every caller;
- the failure-path tests, each `it.failing`. They include the two races, on PostgreSQL, where two
  transactions can meet.

The next PR builds `nextRenewalCheck`, `renewDue`, the notes from each use case, the table and its
migration, the guard in each storage, and the worker's run. It turns each test into `it` without
changing anything else in it.

## Consequences

- **Every billing unit of work that changes a business writes one more row.** It is a global row,
  in the transaction it already has.
- **The worker sees each business after every change, even when there is nothing to do.** A
  look is a few reads in one transaction.
- **A confirmation can now be refused with `BILLING_CHANGED_MEANWHILE`.** core/payments must send
  it again: it already must for a timeout, and a payment is counted once.
- **The worker counts usage itself.** Issuing a renewal reads what the business uses, which
  apps/core counts from identity, tenancy and the products. The worker puts together the part of
  core that billing needs, not all of it.
- **No business has a subscription yet,** so the table starts empty and nothing is backfilled.
- **Days are 24 hours here, as everywhere in billing.** ADR 0047 counts a period in the business's
  own time zone. The lead days and the grace are counted in hours, which agree with local days in
  Cameroon and the UAE, as neither changes its clocks. A country that does would need this looked
  at again.
