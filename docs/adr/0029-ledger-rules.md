# ADR 0029: The rules of the ledger

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** ADR 0001 (the ledger is core's alone; products send journal intents), ADR 0010
  (posting rule seeds and system roles in a country pack), ADR 0027 (the chart's rules, which
  say whether a line may be posted to an account)

## Context

Plan rows 3.5 ⚑ and 3.6 ⚑ are `core/ledger`. Row 3.5 was its failure-path tests, written,
reviewed and merged first (PR 46): 125 tests against functions that threw. This record states
the decisions those tests encode. It covers the rules, as pure functions in
`core/ledger/domain`. Storage, balances, numbering and FX revaluation are the rest of row 3.6.

Plan section 8.5 gives the shape: a journal is posted or does not exist; products send journal
intents with no account in them; the posting engine resolves accounts, validates and posts; a
failure becomes a posting exception, and the event is not lost.

## Decision

### Every journal passes the same checks

`findJournalIssues` is the one gate. A journal the posting engine builds from an event and a
journal an accountant enters by hand pass the same checks, and `planPosting` never returns a
journal that would fail them.

A journal balances in the currency of the books, has at least two lines, and each line has a
debit or a credit (not both, not neither), a branch, and an account that exists, is active, has
no sub-accounts, and may be used by the line's branch. Whether an account may take a line is
asked of `core/accounts/domain` (`judgePosting`), so the chart's rules are not said twice.

### Amounts

Amounts are decimal text, never JavaScript numbers. In the books, a line is in the functional
currency at that currency's smallest unit. On the document, it keeps up to four decimals, in
the document's currency, signed: positive for a debit.

An account kept in one currency takes only journals in that currency.

### Rounding

Each line of an intent is converted to the functional currency at the event's rate and rounded
to the smallest unit, half to even unless the country's pack chooses another mode.

If that leaves debits and credits apart by **at most half a unit per line**, one line to the
account holding `rounding.difference` closes the gap: on the credit side when debits are ahead,
on the debit side otherwise, with a document amount of zero, in the document's branch.

A larger gap is not rounding. It is a posting exception (`unbalanced`), and nothing is posted.
The limit is what rounding can produce at most: each line can be off by half a unit, no more.

### Dates, periods and the lock date

A journal is posted into the period that holds its posting date.

- **OPEN** takes any posting.
- **SOFT_CLOSED** (being closed) takes only an accountant posting by hand. Events are not posted
  into it.
- **CLOSED** takes nothing.
- **The lock date** holds for everyone, and is looked at before the period: nothing is posted on
  or before it.

A fiscal year is twelve monthly periods from the first day of a month. Years follow one another
with no gap and no overlap, so a date has at most one period. Periods close in order and reopen
in the opposite order, so the closed periods are always the first ones.

**An event dated where it cannot be posted** becomes a posting exception, unless the business
has chosen to have such postings moved. Then the journal goes to the first date that can be
posted to, on or after the one asked, never on or before the lock date. The document keeps its
own date, and the outcome says where the journal was moved from. A date with no period at all
is never moved: its fiscal year has to be opened.

### The posting engine

An intent's lines carry a kind and an amount of zero or more. A rule, for that event and that
kind, gives the role and the side; the chart gives the account that holds the role.

- A line of zero is left out.
- A negative amount is refused. A credit note is its own event with its own rules.
- No rule for a kind, or two rules, is an exception. The engine does not guess.
- A role no account holds is an exception.
- A line's branch is its own when it gives one, else the document's.
- Only the dimensions a rule names are copied onto its journal line.

### Posting exceptions

An exception carries the event, the reason, the intent line it is about, and the kind of line
or the role involved. It never carries an amount: exceptions are shown, logged and counted in
places where amounts do not belong.

### Duplicate events

Events are delivered at least once. `judgeEvent` says what to do with one the ledger already
knows: skip it and answer with the journal it gave, or try again when it had ended in an
exception. Planning an event twice gives the same journal. The guarantee under two deliveries
at the same moment is the storage's, and comes with it.

### Reversal

A posted journal is never changed. `planReversal` gives a second journal with every line on the
other side. A journal is reversed once; a reversal is not itself reversed (the original is
posted again instead); a reversal is dated on or after its journal, and is checked as any
journal is. So it is refused when its date is closed, or when one of its accounts has since
been archived: the account is restored first.

### The ledger's rules import the chart's rules

`core/ledger/domain` imports `core/accounts/domain`, for the chart's types and `judgePosting`.
It is the first core lib to import another. Both are pure `domain` libs, the boundary rules
allow it, and the alternative (a port for a pure function over data the caller already holds)
would add ceremony and a second place for the rule to drift.

## Consequences

- `core/ledger` is on the list that needs Henson's line-by-line review.
- The 125 failure-path tests of PR 46 pass unchanged, apart from `it.failing` becoming `it`.
- A chart needs an account holding `rounding.difference` before any journal needs rounding.
  Both country packs' templates must provide it; the use cases will check.
- The use cases must supply what the rules take on trust: the chart, the periods, the lock
  date, the rules, whether the poster is an accountant, what the ledger already holds for an
  event, and whether a journal has been reversed.

## Open

- **A business's own posting rules.** The plan lets a business override a rule. The engine
  takes whatever rule set it is given; storing and editing overrides is the use cases'.
- **Tax fields.** `taxCode` and `taxBase` are carried, not checked. The tax engine (phase 5)
  will say what a valid pair is.
- **Dimensions are ids on trust.** Nothing here checks that a department or a project exists.
- **A reversal of a reversal** is refused. If accountants ask for it, it is a small change.
- **Redirected postings in reports.** A journal moved to another date keeps the document's
  date; how reports show the difference is a reporting decision.
