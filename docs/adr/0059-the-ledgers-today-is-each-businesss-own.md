# ADR 0059: The ledger's today is each business's own

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** Henson
- **Supersedes:** ADR 0057, Consequences, "the ledger's `today` … has to become part of the
  ledger's profile"
- **Relates to:** ADR 0053 (fiscal years opened by postings), ADR 0054 (a business's time zone),
  ADR 0057 (how the services of core answer one another), plan row 3.10b

## Context

A posting opens fiscal years up to the one after today's (ADR 0053), and a balance moved between
accounts, or a contact's opening balance with no day given, is dated today. Today is the
business's own date, in its time zone (ADR 0054): at half past ten at night in UTC on 31 December
it is still the 31st in Douala and already 1 January in Dubai.

The ledger was given `today` as a plain function, `() => string`, with no business in it. The
journey test (ADR 0057) showed what that means on a server: one ledger serves every business, so
one function would give them all the same date. ADR 0057 proposed moving today into the ledger's
profile, which is read for each business.

Looking again, something smaller is enough. Every place the ledger asks for today is already
inside the unit of work it has open for the business. A function called there can read that
business, as tenancy's storage does.

## Decision

- **`today` is asked inside the unit of work, each time it is needed, and may answer with a
  promise.** Its type is `Today`: `() => string | Promise<string>`.
- **So one function serves every business.** On the server it is tenancy's `createBusinessToday`,
  which reads the business the unit of work is open for and gives the date in its time zone.
- **A `today` that answers at once still works**, as every existing test and the desktop's single
  business use it.
- **When today cannot be told, the posting that asked is refused** with that error, and stores
  nothing. A posting is never dated by guessing.
- **It is asked once for each use.** A balance moved, or a contact's opening, is dated and has its
  year opened from the same answer.
- **Nothing else of ADR 0053 changes:** `today` stays optional for the ledger's own postings, and
  without it no year is opened but by hand.

## Consequences

- The ledger's profile is unchanged. No storage code changes.
- The server wires `createBusinessToday` into the ledger, the chart's and the contacts' ledger
  adapters and the opening balances (row 3.11). The onboarding journey does so first.
- Tenancy's row for the business is read once more in each posting that asks. It is one small
  row, in the same transaction.

## Alternatives considered

- **Put today in the ledger's profile** (ADR 0057's first thought). Rejected: it is not a
  setting of the books, every use case would read it whether it needs it or not, and every test
  that sets a date would have to build a profile.
- **Give the ledger a clock and the business's time zone.** Rejected: the ledger would learn
  about time zones, which are tenancy's.
- **A ledger made for each request.** Rejected: it works, but every caller would have to build
  one, and forget to once.
