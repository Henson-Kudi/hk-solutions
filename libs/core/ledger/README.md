# core/ledger

The books of a business: journals, the posting engine that makes them from what products say
happened, fiscal periods, and reversal. Plan section 8.5.

> **Status: the rules are implemented; nothing is stored yet.** The failure-path tests were
> merged first (plan row 3.5, PR 46) and now pass. Use cases, storage, balances and FX
> revaluation are the rest of row 3.6, each with its failure-path tests first. Decisions and
> their reasons: `docs/adr/0029`.

Changes here need Henson's line-by-line review.

## What is here

`domain` is pure: no database, no clock, no framework. It runs on the server, in the browser and
on a phone.

| File          | What it holds                                                                |
| ------------- | ---------------------------------------------------------------------------- |
| `journal.ts`  | `JournalEntry`, `JournalLine`, and the checks every journal passes           |
| `posting.ts`  | the posting engine: a product's journal intent, the rules, and `planPosting` |
| `periods.ts`  | fiscal years, monthly periods, their status, the lock date                   |
| `reversal.ts` | `planReversal`                                                               |
| `errors.ts`   | the error codes                                                              |

Like the chart of accounts, each function takes what is and what is wanted, and returns a plan
or the reason there is none. Nothing is stored here.

## Using it

```ts
const outcome = planPosting(intent, {
  chart,
  periods,
  lockDate,
  functionalCurrency,
  rules,
  mayPostToSoftClosed: false, // an event is never an accountant
  redirectClosedPeriods, // the business's choice
});
if (outcome.outcome === 'journal') {
  // Give it an id and a number, and store it with its balances.
} else {
  // Store outcome.exception for an accountant to see.
}
```

Others: `findJournalIssues` and `validateJournal` for a journal entered by hand, `judgeEvent`,
`planReversal`, `planFiscalYear`, `planPeriodStatus`, `judgePostingDate`, `firstOpenDate`.

`*.failure.spec.ts` holds the failure-path tests, merged before the code. Do not edit one to
make code pass: if one looks wrong, stop and raise it.

## The rules the tests pin

`domain/src/lib/ledger.failure.spec.ts`. The six failures the plan names each have their own
heading in it.

### A journal

| Rule                                                                            | Reported as                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Debits equal credits, in the currency of the books                              | `unbalanced`                                                    |
| At least two lines                                                              | `too_few_lines`                                                 |
| A line has a debit or a credit, not both and not neither                        | `one_side_only`                                                 |
| Amounts are decimal text, zero or more, with no more decimals than the currency | `amount_invalid`                                                |
| A document amount's sign agrees with the line's side                            | `txn_sign`                                                      |
| Every line has a branch                                                         | `branch_missing`                                                |
| The account exists, is active, and has no sub-accounts                          | `account_not_found`, `account_archived`, `account_not_postable` |
| The line's branch may use the account                                           | `branch_not_allowed`                                            |
| An account kept in one currency takes only journals in it                       | `currency_mismatch`                                             |
| The posting date has a period, and the journal names that period                | `period_missing`, `period_mismatch`                             |
| The period is not closed; a period being closed takes only an accountant        | `period_closed`, `period_soft_closed`                           |
| The date is after the lock date, whoever posts                                  | `date_locked`                                                   |

`findJournalIssues` lists every rule broken, with the line. `validateJournal` gives the first as
an error.

### An event

A product's event carries a journal intent: lines with a kind and an amount, and no account.
`planPosting` gives a journal or a **posting exception**. It never gives a journal that would
fail the checks above.

| Situation                                                  | Outcome                                      |
| ---------------------------------------------------------- | -------------------------------------------- |
| No rule for a kind of line, or two                         | exception `rule_missing`, `rule_ambiguous`   |
| No account holds the rule's role                           | exception `role_unheld`                      |
| The lines differ by more than rounding explains            | exception `unbalanced`                       |
| The date is closed, being closed, locked, or has no period | exception, or moved (see below)              |
| The branch may not use the account                         | exception `branch_not_allowed`               |
| A malformed intent: a negative amount, a missing id        | exception `intent_invalid`, `amount_invalid` |
| The same event again, already posted                       | not posted again (`judgeEvent`)              |

## Decisions these tests make

1. **Rounding.** Each line is converted to the currency of the books and rounded to its smallest
   unit. A gap of at most **half a unit per line** is closed by one line to the
   `rounding.difference` role, with a document amount of zero, in the document's branch. A larger
   gap is not rounding and becomes an exception.
2. **Halves round to the even unit**, unless the country's pack chooses otherwise.
3. **A period being closed takes no event.** Only an accountant posting by hand may still use it.
4. **The lock date holds for everyone**, accountants included, and is looked at before the period.
5. **Moving a posting out of a closed period** happens only when the business has chosen it. The
   journal goes to the first date that can be posted to, on or after the one asked. The document
   keeps its own date. A date with no period at all is never moved.
6. **Periods close in order and reopen in the opposite order**, so no open period hides among
   closed ones.
7. **A fiscal year** is twelve months from the first day of a month, right after or right before
   the years that exist.
8. **A journal is reversed once**, by a journal dated on or after it. A reversal is not itself
   reversed. A reversal is checked as any journal is, so it is refused when one of its accounts
   has since been archived.
9. **An intent's amounts are zero or more.** The rule gives the side. A line of zero is left out.
   A credit note is its own event with its own rules, not a sale with negative lines.
10. **Two rules for one kind of line is an exception**, never a guess.
11. **A posting exception names the kind of line or the role, never an amount.**
12. **Amounts.** In the books: the currency's smallest unit. On the document: four decimals.
    Always decimal text, never a JavaScript number.
13. **An event is posted once.** `judgeEvent` says what to do with one the ledger already knows.
    The guarantee itself (two deliveries at the same moment) is the storage's, and its tests come
    with it.

## Not here yet

Row 3.6 is large. As with the chart of accounts, each part gets its failure-path tests first.

- Use cases and storage: journals and their numbering, posting exceptions, the inbox that makes
  an event post once, balances kept in the same transaction and their nightly rebuild.
- FX revaluation.
- The ledger behind `core/accounts`' `AccountLedger` port (has postings, balance is zero, the
  reclass journal).
- Reports.
