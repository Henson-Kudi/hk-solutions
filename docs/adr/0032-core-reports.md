# ADR 0032: The core reports

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decided by:** Henson
- **Relates to:** ADR 0030 (the ledger's storage and balances), ADR 0010 (country packs and their
  statutory reports)

## Context

Plan row 3.7: "Core reports: trial balance, GL, P&L, balance sheet, cash flow, aged AR/AP,
account statement; accrual and cash basis; branch or business", done when there are
"golden-file tests on a seeded fixture for CM and AE".

Three of these depend on what does not exist yet:

- **Aged receivables and payables** need open items: which invoice a payment settles, and when
  each was due. Journal lines carry a contact, but neither due dates nor the link between an
  invoice and its payments. Contacts are row 3.8; invoices, bills and payments are products in
  phase 5.
- **Cash basis** (plan 8.6) recognises an invoice's lines in proportion to the payments
  allocated to it. Lines carry a `paymentAllocationId`, but the allocations themselves are made
  by the sales and purchases products.
- **The cash flow statement** (indirect) sorts every balance sheet movement into operating,
  investing and financing. Which accounts are which is the country pack's to say, by subtype,
  and no pack says it yet.

## Decision

### Five reports now; three later

This row builds the trial balance, the general ledger, the account statement, profit and loss
and the balance sheet, for the whole business or one branch. Aged AR/AP and cash basis come
with the documents they are made from (phase 5); the cash flow statement comes when a pack
classifies its subtypes for it. Each is listed in the ledger's README as owed.

### Reports are pure functions over what the ledger holds

`core/ledger/domain/reports.ts` builds each report from plain data; the use cases in
`core/ledger/application/reports.ts` read that data inside one unit of work, so a report shows
the books at one moment, and write nothing.

- **The statements read the balances**, which are kept per period. So the trial balance and
  profit and loss are over whole periods (from the first day of one to the last day of another)
  and the balance sheet is at the last day of a period. A date inside a period is refused,
  rather than shown with figures that would be wrong.
- **The general ledger and the account statement read the lines**, and take any two dates. Their
  opening balance is the sum of every earlier line.

### What each report shows

- **Trial balance**: per account, what it held before, what moved, and what it holds after, with
  totals and whether they balance. An account that held nothing and had no movement is left out;
  one whose movement nets to nothing is kept.
- **Profit and loss** and **balance sheet**: each section is the accounts of one type as a tree,
  every parent showing what is beneath it, amounts on the type's usual side. A refund shows as
  less income, an overdrawn till as a negative asset.
- **Balance sheet**: income less expenses not yet carried to equity by a closing journal appears
  as "result not yet closed", with equity. The report says whether assets equal liabilities and
  equity; anything else is a fault in the books, and is shown, not hidden.
- **General ledger**: per account, its lines in order (date, journal number, place in the
  journal) with a running balance. Asked for one account, it is an account statement, given even
  when the account is empty.

Amounts are in the functional currency, with that currency's decimals.

### Who may see reports

A new core permission, `reports:view`, granted by default to the manager, the accountant, the
viewer and the external accountant. The owner needs none. Someone limited to branches sees one
of their branches' figures, never the whole business's and never another branch's.

The statutory layouts (SYSCOHADA's états financiers, the UAE's VAT return) are the packs' own
reports, built on these figures later.

### Golden files

`libs/core/ledger/golden` seeds a made-up business on each pack's real chart template and
posting rules (SYSCOHADA normal in XAF, IFRS standard in AED) through one quarter: capital,
invoices, a bill, a payment received and one made, a mistake and its reversal, an invoice in
foreign money that needs a rounding line, a deposit taken and forfeited. Every report is
rendered as plain text and compared with a file a person has checked by hand.

The lib is tagged `scope:core` and `type:test` with no layer, so it may import both the ledger
and the real packs. Nothing depends on it.

## Consequences

- Row 3.7's "done when" holds for the five reports built. Cash flow, aged AR/AP and cash basis
  are owed, each with its golden file when it comes.
- The golden files caught what unit tests could not: both real templates hold every role the
  standard posting rules use, and a quarter posted through them balances.
- A change to any report, or to a pack's template or rules, shows as a change to a golden file
  and must be reviewed as one.

## Open

- **Cash flow statement**: a pack must classify its subtypes into cash, operating, investing and
  financing.
- **Aged AR/AP** and **cash basis**: phase 5, with invoices, bills, payments and allocations.
- **Comparative columns** (this period against the last, or budget) and **exports** (PDF,
  spreadsheet): with `core/documents` (row 3.9) and the clients.
- **Speed.** The statements read every balance of the business; the general ledger reads every
  line in its range. Fine for a year of a small business; to be measured before large ones.
