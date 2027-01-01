# ADR 0142: A new business's starting money

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** Henson, 2027-01-02, for row 4.3: the accounts follow the legal form, the journal
  may be replaced once as opening balances may, and it is dated the day the money came in.
- **Decides:** how a business that starts on HK records the money its owners put in and the first
  costs they paid for it themselves, with or without the Accounting product.
- **Relates to:** ADR 0035 and ADR 0058 (opening balances), ADR 0113 (each journal announced), ADR
  0139 (registration details at onboarding), plan row 4.3 (part c2).

## Context

Onboarding (row 4.3) asks a business that is new where it starts from. An existing business brings
its balances as an opening (ADR 0035). A new one has no balances to bring: its owners put money in,
and they have often paid its first costs themselves (the registration, the notary, a first stock).
Those are events of its first period, not balances it had before HK, so an opening is the wrong
record. SYSCOHADA révisé expenses set-up costs when they are incurred, and IFRS does the same.

Journals are otherwise the Accounting product's. A business without Accounting still needs its
starting money in its books, or its cash and its capital are wrong from the first day.

Which accounts take the money depends on who owns the business. The SYSCOHADA handbook (Acte
uniforme relatif au droit comptable, Journal officiel OHADA, 2017) is explicit:

- **101 Capital social** is a company's capital, brought by its associates. Its exclusions send an
  individual owner's contributions to 103 and associates' temporary payments to 46 (printed pages
  273 to 275).
- **103 Capital personnel** is what the owner of a business run as an individual enterprise brings
  for good. Its exclusions send payments in entities that are not individual to 462 and the owner's
  temporary contributions to 104 (pages 278 and 279).
- **104 Compte de l'exploitant** holds the owner's temporary contributions, among them the business's
  expenses paid "sur la trésorerie privée de l'exploitant". Its exclusions again send entities that
  are not individual to 462 (pages 280 and 281).
- **462 Associés, comptes courants** is what a company owes an associate who paid for it: a debt in
  class 4, not equity (list of accounts, page 242).

The UAE chart (IFRS) has share capital (3100) and an owner's current account (3200), but no owner's
capital for a sole establishment and no account for what a company owes its shareholders.

## Decision

**One journal, posted by core, for every business.** `POST /ledger/starting-money`
posts one GENERAL journal from core (source `core` / `core.starting_money`, event
`core:business:starting_money:<n>`), announced as every journal is (ADR 0113). It needs no product.
The owner may post it, or anyone holding `accounts:opening_balances`, acting for the whole business.

**What it holds.** Two lists, either of which may be empty but not both:

- **Capital paid in:** an amount and the money account it went into. A money account is one whose
  subtype is CASH, BANK or MOBILE_MONEY, at any depth (the wallets and tills part c2 adds).
- **Costs the owners paid:** an amount and the account it is for: an expense, or an asset that is
  not money (equipment, a first stock).

Each capital line posts a debit to its money account and a credit to the capital account. Each cost
posts a debit to its account and a credit to the account of what is owed to the owners. The two
lines of a pair share the branch given, and the pairs keep the order they came in.

**The accounts follow the legal form.** Each legal form in a pack says whether the business is a
sole trader's or a company's (`ownership: 'sole' | 'company'`), and the ledger asks for roles, never
codes:

| Ownership | Capital                                                           | Costs the owners paid                                                                             |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| sole      | `equity.owner_capital` (CM 103; AE a new Owner's capital account) | `equity.owner_account` (CM 104; AE 3200)                                                          |
| company   | `equity.capital` (CM 101; AE 3100)                                | `shareholders.current_account`, a liability (CM a new 4621; AE a new Due to shareholders account) |

The four roles are added to the kernel's list in the tests PR. The pack accounts, the `ownership`
of each legal form and the wiring that gives the ledger the business's ownership come with the code.
A chart that lacks the role it needs is refused, never posted to another account.

**The date.** The day the money came in, today by default: not after the business's today, not
before the first day of its books (its first fiscal year), and in an open period. Missing fiscal
years up to the date are opened, as for an opening.

**Correcting it.** As for opening balances (ADR 0058):

- the same request again posts nothing and answers `replayed`;
- other figures must name the journal that stands (`replaces`), or they are refused
  (LEDGER_STARTING_MONEY_EXISTS, with its id);
- it may be replaced once, while its period is open: the old journal is reversed on its own date and
  the new one posted, in one unit of work; a second replacement is refused
  (LEDGER_STARTING_MONEY_NOT_REPLACEABLE), and after that a correction is an ordinary journal;
- a refusal leaves nothing, and the audit trail records which journals, never an amount.

**Refusals of the figures** are LEDGER_STARTING_MONEY_INVALID, with `details.reason` one of:
`nothing`, `too_many_lines`, `amount_invalid`, `line_repeated`, `not_a_money_account`,
`cost_account_invalid`, `role_missing` (with `details.role`), `ownership_unknown`, `date_invalid`, `date_in_future`,
`before_books`.

**Ledger work, tests first.** The failure-path tests and this ADR merge in their own PR, each test
the code must make pass marked `it.failing`, with stubs that change nothing. The code PR turns them
into `it` and changes nothing else in them.

## Consequences

- A new business's cash, capital and first costs are right from its first day, with or without
  Accounting, and its balance sheet shows a company's debt to its shareholders as a debt.
- Part c2 asks "sole trader or company" of nobody: the legal form chosen at the Company step answers
  it.
- Two more accounts in the UAE chart and one in Cameroon's. Existing businesses' charts are not
  changed; a business whose chart lacks a role is refused with `role_missing`, and can add the
  account.
- The roles for the accounts each pack holds are a judgement an accountant confirms before go-live,
  as for the rest of the charts (docs/country-packs).
