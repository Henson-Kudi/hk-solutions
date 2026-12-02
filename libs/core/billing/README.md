# core/billing

What a business pays. ⚑ Money path: tests are written and merged before the code. ADR 0046 has the
pricing decisions.

| Lib                       | Runs on  | Holds                                                   |
| ------------------------- | -------- | ------------------------------------------------------- |
| `@hk/core/billing/domain` | anywhere | Price books, `priceQuote`, `prorate`, their error codes |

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

## Still to come

Subscriptions (what a business chose, its period, renewal, moving to a new price book version), then
collecting the money through core/payments (plan row 7.1).
