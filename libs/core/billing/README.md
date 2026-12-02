# core/billing

What a business pays. ⚑ Money path: tests are written and merged before the code. ADR 0046 has the
pricing decisions and ADR 0047 the subscription ones.

| Lib                       | Runs on  | Holds                                               |
| ------------------------- | -------- | --------------------------------------------------- |
| `@hk/core/billing/domain` | anywhere | Price books, `priceQuote`, `prorate`, subscriptions |

## A quote

```ts
const quote = priceQuote(book, { products: ['sales', 'inventory'], cycle: 'yearly' }, { users: 7 });
// quote.value.lines, .monthly, .total, .included, .extras
```

- **One pure function for every surface**: the marketing site, onboarding, settings and HK's admin
  show the same number.
- **Every amount is a decimal string in the currency's minor units.** No JS number holds money.
- **Extras are charged, never refused**, by the meter's tiers.
- **Something added mid-period pays only for the days left**: `prorate`, rounded down.

## A subscription

```ts
const plan = planRenewal({ subscription, trialEndsAt, paidAt, held, current, usage, policy, timeZone });
// plan.value.timing.kind: 'renewal' | 'restart'; .quote; .subscription (its new period)
```

- **Pure functions**: they say what a payment or a change gives and costs. They store nothing.
- **A period is the same day each month, in the business's own time zone.**
- **Paid within the grace, it renews** from the old period's end, at the price book it is on.
  **Paid after, it restarts** from the payment, at the current price book.
- **Additions mid-period pay for the whole days left.** Removals, cycle switches and cancelling
  take effect when the period ends, with no refund.

ADR 0047 has the decisions.

## Still to come

The use cases: storing price books and subscriptions, recording each business's time zone, and
writing entitlement claims when a payment is confirmed. Then collecting the money through
core/payments (plan row 7.1).
