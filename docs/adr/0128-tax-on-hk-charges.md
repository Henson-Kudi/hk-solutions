# ADR 0128: The tax on HK's charges

- **Status:** Accepted
- **Date:** 2026-12-31
- **Decided by:** Henson, 2026-12-31: prices are before tax; a charge records its net, tax and
  total; a charge is not issued when the pack has no rate for its day; "has a tax number" means
  the business's registration holds its country's tax number field.
- **Builds on:** ADR 0127 (HK's standing for tax in each country), ADR 0050 (charges and
  payments), ADR 0001 D20 (rates are pack data).

## Context

ADR 0127 records HK's standing in each country. Billing does not use it yet: every charge costs
its price, with no tax. Once staff set a standing, what a business pays has to follow from it, and
each charge has to keep what it was issued with, for the invoice (row 4.6) and for HK's own tax
returns.

## Decision

1. **Prices are before tax.** The price books stay as they are. When tax is due, it is added on
   top.
2. **The treatment is decided when the charge is issued**, from the standing in effect at that
   instant in the business's country:

   | Standing         | The charge                                                                           |
   | ---------------- | ------------------------------------------------------------------------------------ |
   | none in effect   | no tax, and no tax block: as every charge until now                                  |
   | `registered`     | the standard tax                                                                     |
   | `by_customer`    | reverse charge when the business has a tax number; the standard tax when it has none |
   | `reverse_charge` | reverse charge: no tax charged, the business accounts for it                         |
   | `not_liable`     | not liable: no tax charged                                                           |

   It is fixed then. A standing set later never changes a charge already issued; the next charge
   follows it.

3. **The standard tax is the pack's.** Billing asks the country pack for the tax on the net
   amount, at the rate of the issue day where the business is, with the pack's rounding. Billing
   never names a country or a rate.
4. **No rate, no charge.** When HK is registered and the pack has no rate for the day, the charge
   is not issued: the pack's `RATE_NOT_IN_EFFECT` is the answer, and the worker tries a renewal
   again later. HK never undercharges tax it owes.
5. **A tax number is the registration field.** A business "has a tax number" when its registration
   holds its country's tax number field (NIU, TRN), read when the charge is issued. In Cameroon the
   NIU is required, so `by_customer` there means reverse charge.
6. **A charge records it all.** `amount` stays the net price. A charge issued under a standing
   carries `tax`: the treatment, the standing, the pack's tax code (null when none was charged),
   the tax amount and the total. Credit is taken off the total, so what is due is the total less
   the credit. A payment settles a charge only when it is exactly what is due, as before.

## How it is built

- ⚑ Money path, so the failure-path tests merge first, in their own PR, marked `it.failing`
  (`charge-tax.failure.spec.ts` in the billing domain and application, and the
  `chargeTaxConformance` storage case). `chargeTaxOf` and `issueCharge`'s new `tax` input are stubs
  that change nothing until then.
- The code PR then:
  - implements both;
  - reads the standings and the pack's rates in charging and in changes (additions);
  - adds a `taxIdField` to each pack's business definition;
  - adds the tax columns to `billing_charges`, with checks that the total is the net plus the tax
    and that what is due is the total less the credit.

## Consequences

- Nothing changes for any business until staff set a standing.
- A business in a country where HK is registered pays more than the price shown. The prices shown
  before checkout will need to say "before tax", in the UI rows.
- A gap in a pack's rates holds up renewals in that country until it is fixed. That is meant: it is
  loud, and HK's data is at fault, not the business.
