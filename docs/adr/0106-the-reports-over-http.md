# ADR 0106: The reports over HTTP, and a list of journals

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson asked for the reports as a PR of their own, with a list of journals. The
  points marked _proposed_ are defaults put forward in this PR, for Henson to confirm or change at
  review.
- **Relates to:** ADR 0032 (the reports), ADR 0105 (the books over HTTP)

## Context

The five reports of ADR 0032 were built and tested, and no route gave them. A journal could be read
by its id, and nothing said which journals there are.

## Decision

- **Routes**, under `/ledger`:

  | Route                                   | Asks                                        | Needs           |
  | --------------------------------------- | ------------------------------------------- | --------------- |
  | `GET /ledger/reports/trial-balance`     | `from`, `to`: whole periods                 | `reports:view`  |
  | `GET /ledger/reports/profit-and-loss`   | `from`, `to`: whole periods                 | `reports:view`  |
  | `GET /ledger/reports/balance-sheet`     | `asOf`: the last day of a period            | `reports:view`  |
  | `GET /ledger/reports/general-ledger`    | `from`, `to`: any two days                  | `reports:view`  |
  | `GET /ledger/reports/account-statement` | `accountId`, `from`, `to`: any two days     | `reports:view`  |
  | `GET /ledger/journals`                  | `from`, `to`, and `journalType`, `branchId` | `journals:view` |

  Every business has the reports. The list of journals comes with the Accounting product, as the
  journals do. Each report takes a `branchId`; someone limited to branches has to name one of theirs.

- **The reports that give every line cover a year at most** _(proposed)_: 366 days, for the general
  ledger and the account statement. Their opening balance holds everything earlier. The other three
  read the balances and have no limit.
- **The list of journals is read a page at a time**: 50, or up to 100 when asked. The latest comes
  first, by posting date, then by id. The next page starts after the last journal seen, not after a
  count, so a journal posted in between neither repeats one nor hides one.
- **A listed journal has its total and not its lines.** The lines are read one journal at a time.
- **The list shows someone limited to branches what opening a journal would**: only those whose
  every line is of their branches. The others are left out, and nothing says that there are more.

## Consequences

- No migration: the index on the posting date serves the list.
- Cash flow, aged balances and the cash basis are still owed (ADR 0032).
- Exports, as PDF or as a spreadsheet, come with `core/documents`.
- `core/ledger` needs Henson's line-by-line review.
