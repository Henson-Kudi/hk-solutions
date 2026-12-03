# ADR 0035: Opening balances

- **Status:** Partly superseded by 0058
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Supersedes:** ADR 0033, Consequences, "Opening balances … against a new system role for
  opening-balance equity"
- **Relates to:** ADR 0033 (contacts), ADR 0034 (customers' and suppliers' accounts in the ledger)

## Context

ADR 0033 planned to post a contact's opening balance against a new system role, an
"opening-balance equity" account in each country's template. Before building it we looked at what
that account would be.

- **SYSCOHADA (2017) has no opening-balance account.** The French plan uses 890 _Bilan
  d'ouverture_; SYSCOHADA's class 8 is something else. Its list of accounts names no suspense
  account either (handbook, printed pages 238 to 243). Class 47 holds "opérations en instance de
  régularisation" (page 399). 475 is reserved for balances the 2017 revision removed, and no
  debit is set against a credit there (page 400).
- **Xero and QuickBooks** park opening balances in "Opening Balance Equity", a temporary account an
  accountant later clears into retained earnings or capital.

A temporary account works, but only if someone clears it, and small businesses rarely have an
accountant on hand to do so.

## Decision

### At onboarding: an opening balance sheet that balances

Onboarding (plan row 4.3) asks first: **is this a new business, or is it moving from earlier
records** (another software, a spreadsheet, a notebook)?

- **A new business** has no debts yet. Its opening is what the owner brings in (cash, goods,
  equipment) against capital: the owner's account (104 _Compte de l'exploitant_) for a sole
  trader, share capital (101) for a company. In the UAE these are 3200 and 3100.
- **A business moving from earlier records** enters the closing balances of those records. The
  customer and supplier lists must add up to the receivables and payables they detail. The
  opening is posted as **one OPENING journal**, which balances on its own.
- **When the old records do not balance**, the difference is shown, and the business says which
  account takes it: capital or retained earnings. It is never put in a hidden suspense account.

The business does not start trading on HK until its opening balances. No temporary clearing
account is used in either country.

### After onboarding: a contact's opening balance, in one step

A customer or supplier added later may come with a balance from before HK. Recording it is one
step: the amount, which way it runs (they owe us, or we owe them), the date (today unless the
business picks another), and **the account on the other side, chosen by the business**: capital,
retained earnings or another equity account.

- It is posted as an **OPENING journal of two lines**: the contact's collective account, naming the
  contact (ADR 0034), and the chosen account.
- The other side must be an **equity account** the business can post to. It is never the result of
  the year, which only closing computes.
- It is recorded **once per contact and role**. Asked again with the same balance, nothing more is
  posted. Asked with another, it is refused. A mistake is corrected in the books: reverse the
  journal, or post an adjustment.
- It needs the server, and the new permission **`contacts:opening_balance`**: by default the
  manager and the accountant, since it posts to the books.
- The audit trail records which journal, never the amount.

The same one-step choice applies to any account created later with an opening balance (bank,
stock), when those come.

## Consequences

- No new system role is added, and the country templates gain no opening-balance account.
- Contacts reach the books through a port, `ContactLedger`. The ledger provides it as
  `createContactLedger`, the way it provides `createAccountLedger` to the chart of accounts.
- The onboarding flow, with its "new or moving?" question and its opening balance sheet, is
  plan row 4.3.

## Open

- Opening balances in foreign currency: today, the functional currency only.
- Recording a contact's opening balance again after the first was reversed: the event is once per
  contact and role, so it is refused. For now an adjustment is posted by hand.
