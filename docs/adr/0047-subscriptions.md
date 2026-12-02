# ADR 0047: Subscriptions: periods, renewals and changes

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), ADR 0046 (pricing), plan section 11.4 and row 3.9

## Context

The second part of core/billing, and a money path. A subscription is what one business chose: its
products, its cycle, the price book version it is on, and the period it has paid for. This part
decides what a payment gives, and what each change costs. Taking the money is core/payments (plan
row 7.1).

BizTrack had no renewals at all, and no grace: a paid period's end was the end. Changing plan cost
nothing, and took effect at once.

## Decision

### A period is the same day each month (decided by Henson)

- **Monthly:** the same day next month, at the same time of day. **Yearly:** the same date next
  year.
- **The day is the subscription's anchor day**, 1 to 31, from its first paid period. A month
  without it uses its last day, and the next month goes back to the anchor: anchored on the 31st,
  it renews on 31 January, 28 February, 31 March, 30 April.
- **Days are counted in the business's own time zone** (decided by Henson), an IANA name such
  as `Africa/Douala`. A business in Douala that pays at half past midnight on the 15th renews on
  the 15th, whatever the date is in UTC then.
- **The end is the start moved by the whole days between the two dates**, so it falls at the same
  time of day. Where clocks change for summer time, the local time of day may differ by that
  change. Neither Cameroon nor the UAE changes its clocks.

### A payment renews, or restarts (decided by Henson)

What the business had (its paid period, or its trial if it never paid) ended at some instant.

| Paid                                              | It is     | The period starts      | Priced from                |
| ------------------------------------------------- | --------- | ---------------------- | -------------------------- |
| before that end, or within the grace              | a renewal | when the old one ended | the price book it is on    |
| once the grace has passed, or with nothing before | a restart | when it is paid        | **the current price book** |

- **A renewal consumes the overdue days.** Paid on the fifth overdue day, the new period still
  began when the old one ended.
- **A restart is not a renewal.** The business had no working product, so it pays for no time it
  could not use. It also gets no old price: a business cannot let a subscription lapse to keep or
  dodge a price. Its anchor day becomes the day it pays.
- **The grace is HK's setting** (ADR 0045, 7 days by default).
- **A first payment after a trial follows the same rule**, with the trial's end as what ended. Paid
  early, the period starts when the trial ends, so no trial day is lost.

### A subscription keeps its price book until HK moves it (decided by Henson)

- **A renewal is priced from the book the subscription is on.**
- **HK moves a subscription to a new book from an instant it chooses**, at least the notice away
  (30 days by default, HK's setting). The move applies at the first renewal starting at or after
  that instant.
- **The new book** must be a later version of the same country and currency, or a book negotiated
  for the tenant.

### Changes

- **Adding a product, or using more of a meter, mid-period:** charged the difference between what
  the period costs after and before, for the **whole days left**, rounded down (ADR 0046). Part of
  a day is not charged.
- **Using less costs nothing and refunds nothing.**
- **During a trial, or once the period has ended, an addition costs nothing now** and is on the
  next invoice. Extras during a trial are free.
- **Dropping a product:** it stays until the period ends, with no refund, and is not renewed. It is
  refused while a product that stays needs it. Adding it back before then keeps it, at no charge.
- **Switching between monthly and yearly:** from the next renewal.
- **Cancelling:** everything stays until the period ends, with no refund, and it is not renewed. It
  can be undone while the period runs. A cancelled subscription paid again after its grace
  restarts.

### Pure functions

`periodEndOf`, `timingOf`, `planRenewal`, `planAddition`, `planRemoval`, `planCycleSwitch`,
`planPriceMove` and `planCancel` take what is known and answer what a payment or a change gives and
costs. They store nothing and call no one. The use cases that store a subscription, take the money,
and write the entitlement claims come next.

## Consequences

- **Tests first.** The contract (`subscriptions.ts`) and its tests merge before the code:
  - `subscriptions.failure.spec.ts`: every date and amount worked by hand, and every refusal;
  - `subscriptions.property.spec.ts`: rules checked on generated dates and usage.
  - Each test is `it.failing`. The implementation PR turns each into `it` and changes nothing else
    in it.
- **The tests were checked against a scratch implementation** kept outside the repository, under
  Node and the Hermes configuration.
- **A business's time zone is not recorded anywhere yet.** The functions take it as an input. The
  use cases will read it from the business, defaulting from its country pack: owed with them.
- **Not decided here:**
  - what happens to a period already paid when HK's grace setting changes (nothing: a period's
    dates are stored);
  - refunds, which HK does not give for removals or cancellations. Exceptions are staff grants
    (ADR 0045).
- **Next:** the implementation, then the use cases: storing subscriptions and price books, and
  writing entitlement claims when a payment is confirmed.
