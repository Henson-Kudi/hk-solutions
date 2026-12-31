# ADR 0127: HK's own standing for tax, country by country

- **Status:** Accepted
- **Date:** 2026-12-31
- **Decided by:** Henson, 2026-12-24 (HK's VAT status per country is set by staff) and 2026-12-31
  (until it is set HK charges no tax there; the standing may depend on the customer; where HK's
  billing company is established is not decided yet).
- **Builds on:** ADR 0046 (price books), ADR 0120 (the staff console).

## Context

HK bills the businesses that use it: a monthly or yearly subscription, in each country it serves.
Whether HK must add VAT to those charges depends on HK's own position in that country, not on the
business's:

- Where HK's billing company is established is not decided. In one country HK may be a resident
  supplier, and in another a foreign supplier of electronic services.
- In the UAE a foreign supplier's electronic services to a VAT-registered business are normally
  taxed by reverse charge: the business accounts for the tax. A business that is not registered is
  charged the tax by the supplier, who must register for that.
- Cameroon taxes electronic services from abroad at the standard rate, and the commentary read so
  far says a foreign supplier registers and collects. It disagrees on details. The finance laws
  and the DGI's own texts are still to be read before any standing is set there.

None of this is the code's to judge. HK's staff decide it, with HK's accountant, and record it.

## Decision

1. **A standing per country, from an instant on.** HK's staff record, for a country, one of:
   - `registered`: HK is registered and charges the tax on every charge;
   - `by_customer`: HK is registered, and a business that has a tax number accounts for the tax
     itself (reverse charge); a business that has none is charged it;
   - `reverse_charge`: every business accounts for the tax itself;
   - `not_liable`: HK charges no tax there.
2. **No standing means no tax.** A country nobody has set yet is charged no tax, and nothing is
   refused for that. Billing keeps charging as it does today until staff set a standing.
3. **HK's tax number** is recorded exactly for the kinds under which HK is registered, checked by
   the country pack's own `taxIdValidator` and kept in its canonical form. It is an ID number: it
   is never logged and never put in an audit entry.
4. **Never changed, only followed.** A standing starts now or later, never in the past, since a
   charge already issued keeps the treatment it was issued with. To change it, staff set a new one
   from a later instant. The database refuses the application any update, delete or truncate on
   the table, as it does on the audit trails. Two standings of one country cannot start at the
   same instant.
5. **The rates stay in the packs.** A standing says only which treatment applies. The rate is the
   pack's, by date, as for every other tax (ADR 0001, D20).
6. **It is HK's, in no business**, so the table `billing_tax_standings` is outside row-level
   security, like the price books. It is written in a system transaction. It may be read in a
   business's transaction too, because a charge for a business will read its country's standing
   inside that business's own transaction.

This ADR covers the record and its storage. The plan of the rest:

- the staff routes that read and set a standing, behind their own permission, each change in the
  platform trail;
- ⚑ billing applying the standing to each charge. Its failure-path tests merge first, in their
  own PR, then the code.

## Consequences

- Nothing changes in what any business is charged until the charging PRs merge and staff set a
  standing.
- A wrong standing cannot be edited away: it is followed by a correct one, and the history shows
  both. That is the point, since past charges were taxed under the old one.
- When HK's billing company is decided, staff record each country's standing. No code changes.
