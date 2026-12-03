# ADR 0058: A business's opening balances

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Supersedes:** ADR 0035, "The business does not start trading on HK until its opening
  balances"
- **Relates to:** ADR 0029 (the ledger), ADR 0034 (customers' and suppliers' accounts), ADR 0035
  (opening balances), ADR 0053 (fiscal years opened by postings), ADR 0055 (onboarding), plan
  row 3.10

## Context

ADR 0035 decided what an opening is: one OPENING journal that balances, with customers and
suppliers listed one by one, and any difference put on an equity account the business names,
never in a hidden suspense account. It left open when the journal is dated, what it may hold,
and whether it can be corrected.

What others do, read on 3 December 2026:

- **Zoho Books** asks for "the closing balance as on the date of migration", from a trial balance
  at that date, and lists income and expense accounts among those entered. Differences go to an
  "Opening Balance Adjustments" account that the business clears later.
- **Odoo** imports the balances as journal entries, and warns that listing unpaid invoices on top
  of a receivables balance counts them twice.
- **Xero** allows a conversion date in the middle of a year and recommends the start of one.
- **OHADA** (Uniform Act, art. 34): the opening balance sheet of a year is the closing one of the
  year before. It speaks of a move at the start of a year, and is silent on a move during one.

A business rarely moves on the first day of its year, and accountants often finish last year's
accounts weeks after a move.

## Decision

### Dated the first day the business records on HK

- **The opening is dated the first day the business keeps its books on HK**, and holds every
  balance as it stood at the start of that day.
- **On the first day of a fiscal year it is a balance sheet:** assets, liabilities and equity.
  An income or expense account is refused, since the year has earned and spent nothing yet.
- **On any other day it may also hold the year's income and expenses so far**, so that the year's
  result is whole: what the old records had, then what HK records.
- **Last year's result not yet shared out** is entered like any equity balance.
- **Before that day the accounts must hold nothing.** An opening dated after journals already in
  the books is refused: those journals would be counted twice. It may be dated the day the first
  of them was recorded.

### A difference goes where the business says, or nowhere

Unchanged from ADR 0035. When debits and credits differ:

- with no account named, the opening is refused, and the refusal says how much is missing and on
  which side;
- with an equity account named (capital, retained earnings), one more line puts the difference
  there. The result of the year is never that account: only closing computes it.

### It can be replaced once, while its period is open

- **Decided by Henson.** The accountant's final figures for the year before usually arrive once.
- **Replacing reverses the old opening on its own date and posts the new one**, in one unit of
  work: both, or neither. The trail shows the old opening, its reversal and the new one.
- **Once is HK's rule, the same for every business.** It is in the ledger's code
  (`OPENING_RULES.replacements`), not a setting a business can change.
- **After that, or once the opening's period is closed, a correction is an ordinary journal.**
- **A request names the opening it replaces**, as the person saw it. Other balances that name
  none, or another, are refused: nobody replaces an opening they have not seen.
- **The same balances sent again post nothing**, so a request sent twice is safe.

### Who may

- The owner, or someone holding the new permission **`accounts:opening_balances`**: by default
  the accountant, and not the manager.
- The permission belongs to core, not to the Accounting product, so that every business can be
  given its opening.
- Only for the whole business: a person limited to some branches is refused.

### It is optional and may be done at any time

A new business with nothing to bring skips it. Nothing stops a business recording before its
opening is entered. This replaces ADR 0035's sentence, and agrees with ADR 0055, where opening
balances are not a step of onboarding.

## Consequences

- **Customers and suppliers:** the opening holds one amount for each. When Sales is built, the
  business can list the unpaid invoices behind an amount, with their due dates, without posting
  them again.
- **Stock:** the opening holds the value on the stock account. Quantities by item come with
  Inventory, and must agree with it.
- **No new table.** An opening is a journal, found by its event. No storage code changes.
- **One journal's worth of lines:** 1,999, one fewer than a journal takes, so that the line for
  a difference fits. A business with more customers and suppliers owing than that cannot enter
  them all yet.
- The audit trail records who posted which journal and what it replaced, never an amount.

## Open

- A contact whose balance was in the business's opening can still be given a contact's opening
  balance (ADR 0035) by mistake. The screens should not offer it; the ledger does not yet refuse
  it.
- "Holds nothing before that day" is judged account by account. Two contacts whose earlier
  balances cancel out on the same account are not noticed.
- Balances in a foreign currency: today, the business's own currency only (as ADR 0035).
- More than 1,999 lines.

## Alternatives considered

- **Only at the start of a fiscal year.** Rejected: a business joining in March would have to
  enter January and February again, or lose them from the year's reports.
- **Replace as often as wanted.** Rejected by Henson: an opening that can always be rewritten is
  not a record. One replacement covers the usual case.
- **A setting per business for how often.** Rejected by Henson: a business would simply raise
  it.
- **Never replace; correct by journal only.** Rejected: the usual correction is the accountant's
  final figures, and a business without an accountant to hand cannot write that journal.
- **Edit the opening in place.** Rejected: journals are never edited (ADR 0029).
