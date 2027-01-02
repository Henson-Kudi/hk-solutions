# ADR 0143: The first costs a country's pack offers

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** Henson, 2027-01-02, for row 4.3: add the proper accounts to both charts and a
  short list of cost kinds per country; offer registration, legal fees, licences, equipment and
  a first stock.
- **Decides:** which accounts the starting-money screen offers for the costs owners paid
  themselves before a business opened.
- **Relates to:** ADR 0142 (starting money), ADR 0031 (chart of accounts), plan row 4.3 (part
  c2b).

## Context

ADR 0142 lets a new business record the costs its owners paid personally: each has an amount and
an account, an expense or an asset that is not money. It does not say which accounts a person is
offered. A new owner does not know a chart of accounts, and the charts lacked the accounts these
costs belong in: neither had an account for a notary's fees, registration duties or a licence,
so such a cost could only have gone to "sundry expenses".

Both frameworks expense set-up costs by their nature when they are paid. SYSCOHADA révisé no
longer keeps "frais d'établissement" as an asset, and IFRS expenses start-up activities (IAS
38.69(a)). The account is therefore the one for what the money paid for: the notary, the
registration, the licence.

## Decision

**The pack lists the kinds.** `PackChart.startingCosts` lists the kinds of first cost a person is
offered, in order. Each has a key, a name and a short hint in the pack's languages, and the code of
its account. Codes are pack data, as every account of a template is; the screen finds the account
by the code the pack gives and never names one itself.

**Validation.** Keys are lower snake case and unique; no two kinds share an account. Each account
is in every template of the pack, has no sub-accounts, and is an expense, or an asset that is
neither money itself nor beneath a money account.

**Cameroon.** Added from the handbook's list of accounts (pages 254 and 255), in both templates:
632, 6324, 6325, 6328, 6412, 646, 6461, 6462 and 6468. The kinds:

| Kind           | Account | Name                                    |
| -------------- | ------- | --------------------------------------- |
| `registration` | 6468    | Autres droits                           |
| `legal`        | 6324    | Honoraires des professions règlementées |
| `licences`     | 6412    | Patentes, licences et taxes annexes     |
| `equipment`    | 244     | Matériel et mobilier                    |
| `stock`        | 6011    | Achats de marchandises dans la Région   |

**UAE.** Added 5270 Licences and government fees, and 5280 Professional fees. The registration is
paid with the trade licence, so one kind covers both:

| Kind        | Account | Name                         |
| ----------- | ------- | ---------------------------- |
| `licences`  | 5270    | Licences and government fees |
| `legal`     | 5280    | Professional fees            |
| `equipment` | 1610    | Equipment and furniture      |
| `stock`     | 5120    | Purchases of goods           |

**A first stock goes to purchases,** not to the stock account. The Stock product keeps the stock
balance with its quantities; a value posted there without them would leave the two out of step.
This is how the periodic method records a purchase of goods.

**Anything else** is picked from the chart: the screen also offers any account the ledger would
accept for a cost (ADR 0142).

## Consequences

- A notary's bill or a licence lands on its own account from the business's first day.
- A new country's pack says which first costs its people pay; the screen needs no change.
- The accounts, the kinds and their mapping are still for an accountant to confirm
  (docs/country-packs/cm.md and ae.md list the questions).
- Businesses whose books were set up before this keep their charts; they can add these accounts
  from the chart screen.
