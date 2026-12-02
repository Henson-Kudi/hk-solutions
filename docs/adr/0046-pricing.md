# ADR 0046: Pricing: price books, quotes and the days left of a period

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0045 (entitlements), plan section 11.4 and row 3.9

## Context

The first part of core/billing, and a money path: what a business pays. Plan section 11.4 asks for
price books per country and currency, and one pure function, `priceQuote`, so that the marketing
site, onboarding, settings and HK's admin always show the same number.

BizTrack, read for its flows:

- **Prices disagreed** between its database, its marketing site and its documents.
- **Yearly was ten times monthly.**
- **Nothing was ever charged**, so there was no proration, and an "upgrade" cost nothing.

Collecting money is core/payments (plan row 7.1). This part decides what is owed.

## Decision

### A price book is what HK offers

One per country and currency, versioned:

- **a base fee per business**, and what core includes (users, branches);
- **a monthly price per product**, and what each includes;
- **the price of extras per meter**, per extra, per month, in graduated tiers over the extra units;
- **bundles:** products that cost less together, as a percentage off their monthly prices;
- **the months charged for a year** (10 for "pay 10, get 12");
- **the trial's length.**

A book for one tenant (`tenantId`) is a negotiated price.

A book is refused when:

- an amount is not in the currency's minor units, or is negative;
- a meter is included somewhere and has no price;
- a meter's tiers do not rise, or the last one is not open-ended;
- a bundle takes off more than its cheapest product costs. This rule keeps one promise: **adding a
  product never makes the total lower.**

Whether a book's currency is its country's own is the country pack's to say. The use case that
stores a book asks the pack.

### A subscription keeps its price book version (decided by Henson)

- **A subscription stays on the version it started with.** New sign-ups get the current version.
- **HK's staff move existing customers to a new version**, from a date they choose, with notice
  beforehand.

This ADR fixes the `version` field. The move itself is part of subscriptions, the next part.

### A quote

`priceQuote(book, selection, usage)`:

- **The base is always charged**, and each selected product at its monthly price.
- **What is included** adds up over the base and the selected products.
- **Extras are charged, never refused** (ADR 0045): each unit past what is included, by the meter's
  tiers. A meter the book does not price is ignored.
- **Bundles:** of those whose products are all selected, taken in the book's order, each applies
  unless it shares a product with one already applied. The discount is rounded half up to the minor
  unit.
- **Monthly or yearly** (decided by Henson): a year is 12 months for the book's months charged.
- **The answer does not depend on the order** products or usage are given in.
- **Refused:** a product the book does not offer, a selection lacking a requirement, a cycle HK does
  not offer, or usage that is not a whole number from zero.

### The days left of a period (decided by Henson)

Something added mid-period, whether a product or extras, is charged only for the days left, so
everything renews on one date.

- **`prorate`:** amount × days left ÷ days in the period, rounded **down** to the minor unit. A
  fraction of a franc is never charged.
- **Removals** take effect at the period's end, with no refund.
- **Extras during a trial are free**, and shown with what they will cost after it.

### Money

Every amount is a decimal string in the currency's minor units, computed with `Decimal`. No JS
number holds money.

## Consequences

- **Tests first.** This is a money path, so the contract and its tests merge before the code:
  - `pricing.failure.spec.ts`: worked examples in francs and dirhams, and every refusal;
  - `pricing.property.spec.ts`: rules checked on generated price books with `fast-check`, a new
    development dependency.
  - Each test is `it.failing`. The implementation PR turns each into `it` and changes nothing else
    in it.
- **The tests were checked against a scratch implementation** kept outside the repository, under
  Node and the Hermes configuration, so they are known to be satisfiable.
- **Tax on HK's own invoices** is not in a quote. HK bills through its own tenant on the platform
  (plan section 11.4), and the sales product adds tax.
- **Real prices** are plan open item 7. The test books' prices are invented.
- **Next:** the implementation of this contract, then subscriptions (their own tests first).
