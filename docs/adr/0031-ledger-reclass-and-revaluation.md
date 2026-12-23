# ADR 0031: The ledger: moving a balance, and revaluing foreign money

- **Status:** Partly superseded by 0118
- **Date:** 2026-11-30
- **Decided by:** Henson
- **Relates to:** ADR 0027 (the chart: a first sub-account takes over an account in use),
  ADR 0028 (the chart's `AccountLedger` port, which this fills), ADR 0029 (the ledger's rules),
  ADR 0030 (the ledger's use cases and storage)

## Context

This is part 3 of plan row 3.6 ⚑, and the last. Two things the plan names were still missing:

- **The reclass.** ADR 0027 decided that when an account in use gains its first sub-account,
  the sub-account takes over its balance "by a reclass journal, which the ledger posts".
  ADR 0028 gave the chart a port for it. Nothing stood behind the port.
- **FX revaluation.** Plan 8.5: "Month-end revaluation of open AR, AP and bank balances posts to
  the FX gain/loss roles."

The failure-path tests were written, reviewed and merged first (PR 50): 112 tests. This record
states the decisions they encode.

## Decision

### What an account holds

`sumBalances` gives, for each account, branch and document currency, the debits and credits in
the books' currency and the signed total in the documents' currency, summed over periods,
optionally through a date.

**An account holds nothing** when, in every currency, its debits equal its credits and nothing
is left in the documents' money. Branches are taken together: an account is not kept open
because two branches cancel out. A foreign remainder with a zero book amount counts as
something: it is cleared by a revaluation, not ignored.

### The ledger, as the chart asks it

`createAccountLedger` has the shape of the chart's `AccountLedger` port. It runs inside the unit
of work the chart's use case has open and opens none of its own, so the chart and the ledger
change together or not at all.

- **Has postings** is true once a journal line has gone to the account, and stays true. An
  account whose postings were reversed can be archived; it is never deleted.
- **Balance is zero** is the rule above.
- **Move the balance** plans and posts the reclass.

### Moving a balance

One journal per document currency, with a pair of lines per branch: each branch's balance, and
each currency's amount, arrives where it was. It is a `GENERAL` journal, dated today, numbered
like any other, from the source `account.reclass`.

- **It is the one journal that posts to an account with sub-accounts**: the account being
  emptied, which has just become a parent. Every other check a journal passes still applies,
  and the account moved to is checked like any other.
- **Today must be a day that can be posted to.** A closed period, a period being closed or a
  locked date refuses it, and with it the whole takeover: no sub-account, no journal, the parent
  as it was. A period being closed does not take it either: a reclass follows from a change to
  the chart, not from an accountant's decision to post into a closing period.
- **Asked twice, it posts once.** The second time the account holds nothing, so there is nothing
  to move. The key and the currency make the journal's event id, and the ledger's
  one-journal-per-event index stands behind that: a second journal for the same key would be
  refused, not passed over.
- When the documents' amount points the other way from the book amount (which a revaluation can
  leave), only the book amount moves.

### Revaluing foreign money

`revalue` brings what is held in foreign money to the rates given, as of the last day of a
period.

- **What is revalued.** Only accounts whose subtype the country's pack lists: receivables and
  payables ("trade"), and cash, bank and wallets ("financial"). Other accounts keep the amount
  they were booked at, whatever currency their documents were in. Nothing held in the books' own
  currency is touched.
- **The difference.** What is held, times the rate, rounded to the smallest unit, less what the
  books show. A positive difference is a debit on the account and a gain; a negative one a
  credit and a loss. This holds for what is owned and for what is owed alike.
- **Where it goes.** The other side goes to the account holding `fx.gain.trade`,
  `fx.loss.trade`, `fx.gain.financial` or `fx.loss.financial`, per branch. A gain is not netted
  against a loss. The amount in foreign money does not move: only its value in the books does.
- **One journal per currency**, of type `FX`, in that currency, at the rate given.
- **Cumulative.** Nothing is reversed the next day. Each revaluation starts from where the books
  are, so revaluing again at the same rate posts nothing, and at a new rate posts only the
  change. The alternative (post at month-end, reverse on the first) gives the same balances
  with twice the journals.
- **Whole or not at all.** A missing rate for a currency that is held, or a missing gain or loss
  account when one is needed, refuses the revaluation. So does a date that is not a period's
  last day, or that no period holds.
- **A request id posts each currency's journal once.**

`revalue` takes `journals:create`, is not for someone limited to branches, and holds the
calendar for writing: nothing is posted between reading what is held and revaluing it.

Rates come with the request, as decimal text. Where they come from (a feed, a table an
accountant keeps) is not decided here.

## Consequences

- Row 3.6 is done: the ledger posts, keeps periods and balances, reverses, moves a balance and
  revalues, and the nightly check matches.
- `core/accounts` can now be given a real ledger. The tests in `pg-closing.failure.spec.ts` put
  the two together on PostgreSQL as the server will.
- A business cannot split an account in use while the current period is closed or being closed.
  It reopens the period, or waits.
- A chart needs the four `fx.*` accounts before a revaluation needs them. Country packs'
  templates should provide them.
- `LedgerProfile` gains `revaluation` (the pack's subtypes). A business whose pack gives none
  cannot revalue.

## Open

- **A source of exchange rates.**
- **Realised gains and losses** when a foreign invoice is paid at another rate: that is the
  payment's posting rule (phase 5), not a revaluation.
- **Revaluing by contact.** Balances are kept by account, branch and currency, not by customer.
  The totals are right; a per-customer statement of unrealised differences is a report.
- **The audit record of a takeover's journal.** The chart's use case records the takeover; the
  journal names its source. No second record is written for the journal itself.
