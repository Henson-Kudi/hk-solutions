# core/ledger

The books of a business: journals, the posting engine that makes them from what products say
happened, fiscal periods, and reversal. Plan section 8.5.

> **Status: implemented, not yet wired.** This is a money-path row (plan rows 3.5 and 3.6 ⚑).
> The failure-path tests of each part merged before its code (PRs 46, 48 and 50) and now pass.
> Nothing calls it yet: the server must first provide the ports and apply
> `ledgerIntegrityStatements` with the tables. Decisions and their reasons: `docs/adr/0029`
> (the rules), `docs/adr/0030` (the use cases and the storage) and `docs/adr/0031` (moving a
> balance, and revaluing foreign money).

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
   A posting dated in a year that follows the last one opens it, up to the fiscal year after
   today's (ADR 0053). Nothing else is opened but by hand.
   **Today is each business's own** (ADR 0059): `today` is asked inside the posting's unit of
   work and may answer with a promise, so one ledger serves businesses in different time zones.
   On the server it is core/tenancy's `createBusinessToday`.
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

## Use cases and storage

`application` holds the use cases, `infra-pg` the tables and their repository. None of it runs
offline: the books are kept on the server.

| Use case                                           | Who                 | Permission                                                               |
| -------------------------------------------------- | ------------------- | ------------------------------------------------------------------------ |
| `postEvent`                                        | an event's consumer | none: it is not a person                                                 |
| `retryException`                                   | a person            | `journals:create`                                                        |
| `postManualJournal`                                | a person            | `journals:create`                                                        |
| `reverseJournal`                                   | a person            | `journals:reverse`                                                       |
| `openFiscalYear`                                   | a person            | `periods:close`                                                          |
| `changePeriodStatus`                               | a person            | `periods:soft_close`, `periods:close` or `periods:reopen`, by the change |
| `getJournal`, `listBalances`, `listOpenExceptions` | a person            | `journals:view`                                                          |
| `listPeriods`                                      | a person            | `periods:view`                                                           |
| `verifyBalances`, `rebuildBalances`                | the nightly job     | none                                                                     |

```ts
const ledger = createLedger({
  ledger: new PgLedgerRepository(tables, newId),
  unitOfWork: createPgLedgerUnitOfWork(database),
  chart,
  profiles,
  gate,
  audit,
  newId,
});
const result = await ledger.postEvent({ scope, intent }); // posted, duplicate or exception
```

For tests: `createInMemoryLedgerStore()`, `createTestChartReader`, `createTestLedgerProfiles`,
`createFakeLedgerGate` and `createRecordingLedgerAudit`. A new storage must pass
`ledgerRepositoryConformance` and `ledgerRepositoryFailureConformance`.

A test that empties the ledger's tables does so in one `truncate`: they refer to one another.

What the ledger needs from elsewhere comes through ports: `ChartReader` (the chart, read in the
same transaction), `LedgerProfiles` (functional currency, posting rules, lock date, whether to
move postings out of closed periods), `BusinessGate` and `LedgerAudit`.

Tables: `fiscal_years`, `periods`, `journals`, `journal_lines`, `posting_exceptions`,
`account_balances`, `journal_sequences`.

### What the failure-path tests pin

`application/src/lib/ledger.failure.spec.ts`, `application/src/lib/conformance.ts` and
`infra-pg/src/lib/pg-ledger.failure.spec.ts`.

1. **An event is posted once.** A second delivery gives "duplicate" and the first journal's id,
   uses no number and touches no balance, also when five deliveries arrive at the same moment.
   The event's id is what counts: the same id with other contents is still not posted again.
2. **An event that cannot be posted is kept**, as a posting exception holding what it asked
   for, and `postEvent` succeeds. A redelivery while the exception is open does not retry it:
   an accountant does, with `retryException`.
3. **A journal, its lines, its number and its balances are stored together or not at all.**
   Numbers have no gaps: a posting that fails gives its number back.
4. **Balances are kept in the same transaction**, by account, period, branch and currency.
   `verifyBalances` compares them with the lines and says where they differ; `rebuildBalances`
   puts them right from the lines alone.
5. **A period cannot close under a posting.** Posting holds the business's calendar for
   reading, closing for writing: a close waits for postings under way, and no journal lands in
   a period after it has closed.
6. **A request sent twice is done once**: a manual journal and a reversal carry a request id.
   An id used for one thing cannot be used for another.
7. **Who may do what.** The table above. One permission does not stretch to another. Someone
   limited to branches enters and reverses only journals whose every line is theirs, is not
   told that other journals exist, and does not get the business's balances or exceptions.
8. **A period being closed** takes a manual journal only from someone who holds
   `periods:soft_close`, and never an event. **The lock date** refuses everyone.
9. **Journals are written once.** The app role has no UPDATE or DELETE on `journals` and
   `journal_lines`, and a trigger refuses, at commit, a journal of fewer than two lines or
   whose debits and credits differ, whatever code wrote it (`ledgerIntegrityStatements`).
10. **The tables are a second wall**: one journal per event, one reversal per journal, one
    number once, a period and a reversed journal of the same business, a line on exactly one
    side, a check on every field with a fixed set of values, and row-level security with no
    exemption.
11. **The audit trail never carries an amount.**

## Reclass and revaluation

The last part of plan row 3.6. Its failure-path tests: `domain/src/lib/closing.failure.spec.ts`,
`application/src/lib/closing.failure.spec.ts`, `application/src/lib/closing-conformance.ts` and
`infra-pg/src/lib/pg-closing.failure.spec.ts`.

| What                                                                       | Where                     |
| -------------------------------------------------------------------------- | ------------------------- |
| `isZeroBalance`, `planReclass`, `planRevaluationWithReversals`             | `domain`                  |
| `sumBalances` on the storage port: what accounts hold, summed over periods | `application`, `infra-pg` |
| `createAccountLedger`: the ledger as `core/accounts` asks for it           | `application`             |
| the `revalue` use case                                                     | `application`             |

Giving the chart of accounts its ledger, where the server is put together:

```ts
const chart = createChartOfAccounts({
  accounts,
  unitOfWork,
  profiles,
  gate,
  audit,
  newId,
  ledger: createAccountLedger({
    ledger: ledgerRepository,
    chart: { chart: () => accounts.list() },
    profiles: ledgerProfiles,
    newId,
    today, // the date where the business is
  }),
});
```

Revaluing at a month-end:

```ts
await ledger.revalue({ scope, actor, asOf: '2026-03-31', rates: { EUR: '655.957' }, requestId });
```

### What these failure-path tests pin

1. **An account holds nothing** when, in every currency, its debits equal its credits and
   nothing is left in the documents' money. Branches are taken together.
2. **Moving a balance** (when an account in use gains its first sub-account) posts one journal
   per currency, with a pair of lines per branch, dated today. Each branch's balance and each
   currency's amount arrive where they were.
3. **These are the only journals that post to an account with sub-accounts**: the one being
   emptied. The account moved to is checked like any other.
4. **A takeover is refused whole when today cannot be posted to**: a closed period, a period
   being closed, a locked date. No sub-account, no journal, the parent as it was.
5. **The chart's use cases ask the real ledger**, inside their own transaction: has postings,
   balance is zero, move this balance. An account whose postings were reversed still has
   postings, so it is archived, never deleted.
6. **Only money and amounts owed are revalued**: the accounts whose subtype the country's pack
   lists as trade (receivables, payables) or financial (cash, bank). Never another account, and
   never what is held in the books' own currency.
7. **A revaluation is as of the last day of a period**, and counts what was held through it.
8. **The difference** is what is held times the rate, rounded, less what the books show. It
   goes on the account, and the other side to the gain or the loss account of its class, per
   branch. A gain is not netted against a loss. The foreign amount itself does not move.
9. **Revaluing again changes only what is still different.** Superseded in part by ADR 0118:
   what is owed is now reversed the next day (below).
10. **Rates come with the request**, as decimal text, and none for the books' own currency. A
    missing rate for a currency that is held, or a missing gain or loss account when one is
    needed, refuses the whole revaluation.
11. **`revalue` takes `journals:create`**, is not for someone limited to branches, and holds the
    calendar so that nothing is posted between reading what is held and revaluing it.
12. **A request id posts each currency's journal once**, for a reclass and for a revaluation.
13. **Three requests to take over the same account at once** give one sub-account, one journal,
    and the role on one account.

## Revaluing by the country's rules (ADR 0118)

The country's pack says how foreign money is revalued (`PackChart.revaluation`), and
`createPackLedgerProfiles` gives it to the ledger. Its failure-path tests:
`domain/src/lib/revaluation-rules.failure.spec.ts` and
`application/src/lib/revaluation-rules.failure.spec.ts`.

```ts
const { journals, reversals, notRevalued, replayed } = await ledger.revalue({
  scope,
  actor,
  asOf: '2026-03-31',
  rates: { EUR: '655.957' },
  requestId,
});
```

1. **Money is realised.** Cash, bank and wallets (`financial`) go to the exchange gain or loss,
   and are never reversed.
2. **What is owed is reversed the next day.** Receivables, payables and, where the pack says
   so, loans are put back at their historical cost, line for line, in a second journal dated
   the day after (`fx.revaluation.reversal`). Settlement is then measured against that cost.
3. **Where the differences on what is owed go is the pack's.** Under `profit_or_loss` (IFRS,
   the UAE) they go to the gain or loss of their class. Under `conversion_difference`
   (SYSCOHADA, Cameroon) they go to the conversion difference of a receivable or a payable
   (478/479), never to the result, and a probable loss also takes a provision of the same
   amount (6591 / 4991).
4. **Reversed and not reversed amounts never share a line**, and gains are never netted
   against losses.
5. **What the pack leaves out is listed**, in `notRevalued`, and asks for no rate: in Cameroon,
   loans over a year, spread over their term (AUDCIF Art. 56), are not revalued yet.
6. **Any period end.** The day after must be open; a year-end revaluation opens the next fiscal
   year for its reversal, as any posting does (ADR 0053).
7. **A request id posts each journal and each reversal once**, and each is recorded in the
   audit trail; a reversal's record says `reversal: true`.

## Reports

Plan row 3.7. `domain/src/lib/reports.ts` builds each report from plain data;
`application/src/lib/reports.ts` (`createLedgerReports`) reads that data in one unit of work.
Every report takes `reports:view`, and is for the whole business or one branch.

| Report             | Over                       | Read from |
| ------------------ | -------------------------- | --------- |
| `trialBalance`     | whole periods              | balances  |
| `profitAndLoss`    | whole periods              | balances  |
| `balanceSheet`     | the last day of a period   | balances  |
| `generalLedger`    | any two dates              | lines     |
| `accountStatement` | any two dates, one account | lines     |

Golden-file tests on the real Cameroon and UAE templates are in `libs/core/ledger/golden`.
Decisions and their reasons: `docs/adr/0032`.

## Customers' and suppliers' accounts

`domain/src/lib/third-party.ts`. Decisions and their reasons: `docs/adr/0034`.

- **A customers' or suppliers' account** holds `ar.trade`, `customer_advances`, `ap.trade` or
  `supplier_advances`, or has the same type and subtype as one that does (4112 beside 4111).
- **Every line on one names its contact**, or the journal is refused (`contact_missing`).
- **A receivable or a payable goes to the collective account its contact has chosen**, read
  through `CollectiveAccountsReader`, or to its role's account. Advances stay on their role's.
- **Balances are kept per contact.** `sumBalances` sums across contacts unless asked
  `byContact`. Reclass and revaluation ask for each contact's share, so each moves and is
  revalued under its contact's name.

The failure-path tests are `third-party.failure.spec.ts` in `domain`, `application` and
`infra-pg`, and the storage cases in `application/src/lib/contact-balances-conformance.ts`.

## A contact's opening balance

`domain/src/lib/contact-opening.ts` plans it; `application/src/lib/contact-ledger.ts`
(`createContactLedger`) posts it for core/contacts, inside the contacts' unit of work. Decisions
and their reasons: `docs/adr/0035`.

- One OPENING journal of two lines: the contact's collective account, naming the contact, and the
  equity account the business chose. Never the result of the year.
- Once per contact and kind (`contactOpeningEventId`): the same balance again is a replay, another
  is refused (`LEDGER_OPENING_EXISTS`).
- Dated today unless asked otherwise, in the functional currency.

## A business's opening balances

`domain/src/lib/opening-balances.ts` plans them (`planOpeningBalances`);
`application/src/lib/opening-balances.ts` (`createOpeningBalances`) posts and replaces them.
Decisions and their reasons: `docs/adr/0058`.

- **One OPENING journal**, dated the first day the business keeps its books on HK, with every
  balance as it stood at the start of that day.
- **On the first day of a fiscal year, a balance sheet only.** On any other day it may also hold
  the year's income and expenses so far.
- **A line on a customers' or suppliers' account names the contact.**
- **A difference goes to the equity account the business names, or the opening is refused**, and
  the refusal says how much and on which side. Never the result of the year.
- **Before that day the accounts must hold nothing** (`held_before`).
- **Replaced once, while its period is open** (`OPENING_RULES.replacements`, HK's rule and not a
  business's setting): the old journal is reversed on its own date and the new one posted, in one
  unit of work. The request names the journal it replaces.
- **The same balances sent again post nothing.**
- **Who:** the owner, or `accounts:opening_balances`, for the whole business.

## Not here yet

- The cash flow statement: a pack must first classify its subtypes into cash, operating,
  investing and financing.
- Aged receivables and payables, and reports on a cash basis: they need invoices, payments
  and their allocations (phase 5).
- Where exchange rates come from: `revalue` is given them.
- An event on the outbox when a journal is posted (`core.journal.posted`): with the other
  outbox work, in row 3.11.
- A business's own changes to its posting rules: the rules come from `LedgerProfiles`.
- Comparative columns and exports (PDF, spreadsheet).
