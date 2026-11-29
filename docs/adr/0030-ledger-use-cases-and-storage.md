# ADR 0030: The ledger: use cases and storage

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** ADR 0029 (the ledger's rules, which these use cases apply), ADR 0028 (the
  chart's use cases, built the same way), ADR 0001 (ports, tenant isolation, inbox and outbox),
  ADR 0023 (the audit trail)

## Context

ADR 0029 gave the ledger its rules, as pure functions that plan a journal. This record covers
part 2 of plan row 3.6 ⚑: what stores the books and carries a plan out.

It is a money-path row, so the failure-path tests were written, reviewed and merged first
(PR 48): 157 tests against functions that threw and tables with columns only. This record
states the decisions those tests encode.

## Decision

### A posting is whole or not made

A journal, its lines, its number and its balances are written in one tenant transaction. If
anything fails, none of it remains, and the number it took is given again: journal numbers have
no gaps.

`insertJournal` is one port method that stores the journal and adds its lines to the balances,
so no caller can do one and forget the other.

### An event is posted once

Events are delivered at least once, and two deliveries can arrive together. `postEvent` takes a
lock on the event's id, looks at what the ledger already holds for it, and only then posts:

- a journal already there: "duplicate", with that journal's id. No number is used, no balance
  touched;
- an exception already there: that exception again. A redelivery does not retry it;
- nothing: the journal is planned and stored, or the exception is.

The event's id is what counts. The same id with other contents is still not posted again: an
event is a fact, and facts do not change. Under the lock sits a unique index on the business and
the event id, which refuses a second journal whatever code tries.

This is the inbox of ADR 0001, kept in the ledger's own tables: the journal's row is the record
that its event was consumed, written in the same transaction as its effect.

### An event that cannot be posted is kept

`postEvent` succeeds when the engine gives a posting exception: the exception is stored with
what the event asked for, and the consumer is told the event was handled. So it is not lost,
and is not redelivered for nothing.

An accountant fixes the cause and calls `retryException`, which plans the stored intent again
against the chart, rules and settings as they are now. It posts and resolves the exception, or
records the new reason and counts the attempt.

### A request sent twice is done once

A manual journal and a reversal carry a request id, stored as the journal's event id. Sent
again, the request gives the first journal and does nothing. An id used for one thing cannot be
used for another.

### A period cannot close under a posting

Everything that posts holds the business's calendar for reading; everything that changes a year
or a period holds it for writing. Many postings run at once. A close waits for those under way,
and a posting that starts after it sees the period closed. No journal lands in a period after
it has closed.

### Balances

`account_balances` holds one row per account, period, branch and document currency: debits and
credits in the functional currency, and the signed total in the document's. They are added to
in the transaction that stores the journal.

`verifyBalances` compares them with what the lines give and lists every difference;
`rebuildBalances` replaces them from the lines. This is the nightly job of the plan: verify,
alert on a difference, rebuild. Both hold the calendar for writing, so no posting lands between
two readings.

### Journal numbers

One sequence per business and journal type, formatted `SALES-000042`. The number is taken in
the journal's transaction by one statement that locks the sequence's row, so two postings never
share a number and a failed one gives its number back.

Legal document numbering (invoices) is `core/documents`' (plan 14.4), not this.

### Who may do what

| Use case                                           | Permission                                                    |
| -------------------------------------------------- | ------------------------------------------------------------- |
| `postEvent`, `verifyBalances`, `rebuildBalances`   | none: called by the system, not by a person                   |
| `postManualJournal`, `retryException`              | `journals:create`                                             |
| `reverseJournal`                                   | `journals:reverse`                                            |
| `getJournal`, `listBalances`, `listOpenExceptions` | `journals:view`                                               |
| `listPeriods`                                      | `periods:view`                                                |
| `openFiscalYear`                                   | `periods:close`                                               |
| `changePeriodStatus`                               | `periods:close` to close, `periods:reopen` to reopen a closed |
|                                                    | period, `periods:soft_close` for anything else                |

The owner needs none. One permission does not stretch to another. Opening a fiscal year takes
`periods:close` because the registry has no permission of its own for it.

**A period being closed** takes a manual journal or a reversal only from someone who holds
`periods:soft_close`. It never takes an event: an event is not an accountant. **The lock date**
refuses everyone.

**Someone limited to branches** enters and reverses only journals whose every line is of their
branches, is told a journal that touches another branch does not exist, and does not get the
business's balances or its posting exceptions.

### The tables are a second wall, and journals are written once

Seven tenant-scoped tables, each with row-level security and no exemption: `fiscal_years`,
`periods`, `journals`, `journal_lines`, `posting_exceptions`, `account_balances`,
`journal_sequences`.

Whatever code writes to them:

- one journal per event, one reversal per journal, one number once;
- a journal's period, and the journal it reverses, belong to the same business;
- a line is on exactly one side, with a document amount that does not contradict it;
- a period is one calendar month; a fiscal year is twelve from the first of a month;
- an exception is resolved exactly when it has a journal;
- every field with a fixed set of values is checked.

Two things a table definition cannot say are in `ledgerIntegrityStatements`, for the migration:

- **UPDATE, DELETE and TRUNCATE on `journals` and `journal_lines` are revoked from the app
  role.** No code path of a service can change the books.
- **A trigger refuses, when the transaction commits, a journal of fewer than two lines or whose
  debits differ from its credits.** It runs at commit because a journal and its lines are
  written in several statements.

**A journal line has no foreign key to its account.** The accounts table is defined by
`core/accounts`; this lib's table factory does not know it. The use cases check every line
against the chart, read in the same transaction, before anything is written. Branches, contacts
and the other dimensions belong to other services and are ids on trust.

Amounts are `numeric(20,4)`. Read back, an amount equals the one stored, in its shortest form.
An exception's intent is stored as the JSON text it arrived as, so it is read back exactly.

### What the ledger needs from elsewhere comes through ports

`ChartReader` (the chart, in the same transaction), `LedgerProfiles` (functional currency,
posting rules, lock date, whether to move postings out of closed periods, rounding mode),
`BusinessGate`, and `LedgerAudit`. `core/ledger/application` imports no other service's
application code.

### The audit trail

What people do is recorded: a manual journal, a reversal, a retry, opening a year, changing a
period. With numbers, dates and choices; never an amount. An event posted by the system leaves
no audit record of a person: the journal itself names its source.

## Consequences

- `core/ledger` is on the list that needs Henson's line-by-line review. The table definitions
  and `ledgerIntegrityStatements` become a migration in row 3.11.
- The 157 failure-path tests of PR 48 pass unchanged, apart from `it.failing` becoming `it`.
- Row 3.6's "done when" holds for what exists: the 3.5 tests are green, and the rebuild matches.
- Whatever wires the server must provide the four ports, apply the integrity statements with
  the tables, and run `verifyBalances` nightly.
- Tests that empty these tables must do so in one statement: they refer to one another.

## Open

- **`core.journal.posted` on the outbox.** The plan has core announce each journal, so a product
  can link it to its document. Nothing consumes events until row 3.11; owed there, with the
  outbox work of identity, tenancy and the chart.
- **A business's own posting rules.** The rules come through `LedgerProfiles`. Storing a
  business's changes to its pack's rules is not built.
- **A foreign key from a line to its account** (above). It needs the two table factories to
  know each other.
- **FX revaluation, and the ledger behind `core/accounts`' `AccountLedger` port**: part 3 of
  this row.
- **A permission for opening a fiscal year.**
- **Reports** (trial balance, general ledger): phase 5. The balances are there for them.
