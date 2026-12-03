# ADR 0053: Fiscal years are opened by the postings that need them

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Supersedes:** ADR 0029, "Dates, periods and the lock date", the rule that a date with no
  period can only be posted to after someone opens its fiscal year
- **Relates to:** ADR 0029 (the rules of the ledger), ADR 0030 (the ledger's use cases and
  storage), ADR 0035 (opening balances), plan row 3.9b

## Context

Until now a fiscal year existed only when someone with `periods:close` opened it. On the first
working day of a new year, the first invoice became a posting exception, and a journal entered by
hand was refused, until that person acted. A small business has nobody whose job that is.

Naqood, a UAE accounting product Henson looked at, creates a fiscal year when a journal is dated
outside the existing ones, and lets the user add a year by hand as well.

What the law says, read in the OHADA Uniform Act on accounting law (2017):

- **Article 7** (printed page 15): the annual statements cover a period of twelve months, the
  _exercice_, which coincides with the calendar year. The first may be shorter than twelve months
  when the business starts in the first half of the year, and may be longer when it starts in the
  second half.
- **Article 34** (printed page 24): the opening balance sheet of a year must correspond to the
  closing balance sheet of the year before.

Our years already follow one another with no gap, each twelve months from the first day of a
month (ADR 0029). So the year after the last one is fully determined: opening it asks nobody
anything. And because the ledger is one continuous list of lines, a year's opening balances are
the sum of what came before; Article 34 holds by construction, as long as closed periods stay
closed.

## Decision

### A posting opens the fiscal year it is dated in, when that year follows the last one

- **Every posting does**: an event from a product, a posting exception tried again, a journal
  entered by hand, a reversal, a balance moved when the chart changes, and a contact's opening
  balance.
- **Every missing year up to the date is opened**, oldest first, so there is never a gap. A
  business that posted nothing for three years gets the three.
- **Each is the year adding it by hand would give**: twelve monthly periods, all open.
- **It needs no permission.** Nobody chose anything: the year follows from the last one. Adding a
  year by hand still takes `periods:close`.

### Only forwards, and never the first year

- **The first fiscal year is the business's to choose**, at onboarding: its start month is the
  country pack's default (January in Cameroon and in the UAE) unless the business picks another.
  Henson decided to keep that choice open in Cameroon too.
- **A date before the books began opens nothing.** A year before the first one changes what the
  opening balances mean (ADR 0035). It is added by hand, with the permission.

### No further than the fiscal year after today's

- **Decided by Henson.** A posting may open years up to and including the fiscal year after the
  one that holds today, in the business's own date.
- **A date beyond that opens nothing**, and is judged as it always was: an event becomes a posting
  exception (`period_missing`), anything else is refused (`LEDGER_PERIOD_NOT_FOUND`). A mistyped
  year such as 2062 creates nothing.
- **An exception waiting for a year is posted when it is tried again** once today has moved on.

### In the unit of work of the posting

- **The year and the journal are written together.** When the journal is refused, the year is not
  kept. When an event becomes a posting exception for another reason, the year is kept with the
  exception: the retry will need it.
- **Opening a year holds the business's calendar for writing** (ADR 0030), taken before the
  posting holds it for reading. Several postings that need the same new year at the same moment
  open it once, and all are posted.
- **A posting whose date has its period holds the calendar for reading only**, as before. Postings
  do not queue behind each other because of this ADR.

### What does not open a year

- **Revaluing foreign money.** It values what is held on a day the books already reach.
- **A ledger that is not told today's date.** `today` is optional where the ledger's service is
  built; without it, years are opened by hand only. The server passes it (row 3.11).

### Not in the audit trail

The audit trail records what people do to the books. Nobody opens these years, so they are not
recorded there. They are in the list of fiscal years like any other, created at the moment of the
first journal dated in them.

## Consequences

- **Two tests merged earlier named dates that now open a year**, and were given dates that still
  have no period: a contact's opening balance dated 2027-02-01 with today in 2026 is now dated
  2028-02-01, and a balance moved "today, 2027-01-02" is now moved on 2025-12-31, before the books
  began. Both still test that a date no period holds is refused and leaves nothing behind.
- **A long first year is not modelled.** Article 7 allows a first _exercice_ of more than twelve
  months. Our years are twelve months. This matters to the year-end close (phase 5), which must
  be able to close such a first year as one; it does not matter to opening years.
- **A unit of work that posts twice across a new year** takes the calendar for reading and then
  for writing. Two of those at the same moment, for the same business, would wait on each other
  and PostgreSQL would stop one. No use case does this today.
- The design for the web app shows years appearing by themselves, and an "Add fiscal year" action
  for a year before the first or beyond the limit.

## Alternatives considered

- **A scheduled job that opens next year every December.** Rejected: it opens years for
  businesses that have stopped, and it still leaves a business that was inactive for a year with
  no period on the day it comes back.
- **No limit**, as Naqood describes. Rejected by Henson: one mistyped date would create decades
  of empty years.
- **Today's fiscal year only.** Rejected by Henson: a document dated next January, entered in
  December, would wait for someone to add the year.
- **Fix January for Cameroon.** Article 7 says the year is the calendar year. Henson chose to keep
  January as the default and leave the choice open.
