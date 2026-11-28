# ADR 0027: The rules of a chart of accounts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** ADR 0001 D19 (one chart per business), ADR 0010 (the country pack kernel: chart
  templates and system roles), ADR 0011 (the Cameroon pack; its decision on sub-accounts and
  roles is carried out here)

## Context

Plan row 3.4 ⚑ is `core/accounts`: "account domain rules (section 8.2), template instantiation,
CSV import with role mapping, sub-account creation with reclass, branch policy, archive", done
when there are "tests for every rule in 8.2 and 8.3".

It is a money-path row, so its failure-path tests were written, reviewed and merged first
(PR 42): 216 tests against a contract whose functions threw. This record states the decisions
those tests encode. It covers the first half of the row: the rules, as pure functions. The use
cases, the storage and the reclass journal are the second half.

## Decision

### The rules are pure functions that plan a change

Every change to a chart is a function that takes the chart as it is and what someone wants, and
returns either the reason it cannot be done or the accounts as they must be saved. Nothing is
stored and no journal is posted in `domain`. What the ledger knows is passed in as plain facts:
"this account has postings", "its balance is zero".

So the rules run the same on the server, in the browser and on a phone, and can be tested
without a database or a ledger. One function, `findChartIssues`, checks a whole chart against
every rule; the tests apply each accepted plan and check the chart is still sound.

### Parents and leaves

Only an account with no active sub-account can be posted to. `isPostable` is stored, and is
kept equal to that.

**When an account that is in use gains its first sub-account, that sub-account takes it over.**
"In use" means it has postings or holds a role. A parent cannot be posted to, so:

- its balance moves to the sub-account by a reclass journal, which the ledger posts; history is
  not rewritten;
- its role moves to the sub-account, so products that find their account by role still find one
  they can post to;
- if the parent was a locked system account, the sub-account is locked too.

The caller says which sub-account takes over (`takesOverParent`). Adding any other first
sub-account to an account in use is refused (`PARENT_NEEDS_HEIR`), and the flag is refused where
there is nothing to take (`HEIR_NOT_NEEDED`). This is how ADR 0011's decision is kept: a
merchant may add sub-accounts under any account, and a role is never left on an account that
cannot be posted to.

A parent whose sub-accounts are all archived is a leaf again. Bringing one back while the parent
has come into use on its own is refused for the same reason.

### What never changes

- An account's **type**. A sub-account has its parent's.
- A **locked** account's code and subtype. It cannot be archived or deleted, and its role is not
  moved by hand. It can be renamed.
- The **currency** of an account that has postings.

### Roles

A role is one of the registered system roles (ADR 0010). It sits on exactly one account, which
must be active, have no sub-accounts, and not be a branch's own. An account holds one role. A
role the business's products need can be moved but not left unheld.

An account that holds a role cannot be archived or deleted: the role is moved first.

### Archive, never delete

An account with postings is never deleted. It is archived, and only with a zero balance and no
active sub-account. An archived account keeps its code: a new account cannot reuse it, because
old journals still show it. An account that was never used can be deleted.

### Branches (plan section 8.3)

There is one chart per business. Each account's policy says how branches may use it, and covers
everything beneath it.

- `BRANCH_RESTRICTED` takes postings only from the branches it lists.
- A sub-account a branch added for itself takes postings only from that branch. It sits beneath
  an account that is `BRANCH_EXTENDABLE`, has no policy of its own, and never holds a role.
- **`HIDDEN_IN_BRANCHES` hides an account from what branch staff see and choose from. It does
  not refuse a branch's postings.** Every journal line carries a branch, and a branch's sale
  posts its VAT to the tax control account, which is hidden. Two functions keep the two
  questions apart: `branchMayPostTo` and `isVisibleInBranch`.
- Someone acting for one branch may add accounts only beneath one open to it, and change only
  that branch's own.
- An account is not closed to branch sub-accounts while branches have some beneath it.

### A chart from a template

`instantiateTemplate` copies a pack's template into a business's own chart: one account per
template account, each with a new id. The result is checked whole, so a template that breaks a
rule gives no chart. After that the template is not consulted, except to propose accounts for
roles a business comes to need when it turns a product on (`proposeAccountsForRoles`): create
the template's account, give the role to an existing free account with the template's code, or
ask the person to choose.

### A chart from a CSV file

Reading is in two steps, because the person has to be asked something in between.

1. `parseChartCsv` turns the file into rows. It checks the file's shape only.
2. `planChartImport` turns rows and a mapping of roles to account codes into a chart. Every rule
   is checked, and every role the business's products need must be held, or nothing is
   returned.

Between the two, `unmappedRoles` lists what is still to map and `suggestRoleMapping` proposes
accounts by the codes the country's template uses.

Columns: `code`, `name` (or `name_en` and `name_fr`), `type`, and optionally `parent`,
`subtype`, `role`, `currency`. A comma or a semicolon separates them, since spreadsheets in
French save with semicolons. One name serves both languages until the business translates it.
An imported chart is never locked: it is the business's own.

An error names the line and the reason, never the text of a cell.

The file is read with `papaparse`, a small library with no dependencies that runs on Hermes.
Quoting rules in CSV are easy to get subtly wrong, and this is not the place to find out.

### Limits

12 levels of nesting (the limit of a pack's template), 5,000 accounts in a chart, codes of up to
20 characters, an import file of up to 2 million characters.

## Consequences

- `core/accounts/domain` is on the list that needs Henson's line-by-line review.
- The 216 failure-path tests of PR 42 pass unchanged, apart from `it.failing` becoming `it`.
- The use cases must supply the facts the rules take on trust: whether an account has postings
  and whether its balance is zero. Those come from the ledger, through a port, in the second
  half of the row.
- A takeover is two things that must happen together: the accounts saved, and the reclass
  journal posted. That is the use case's job, in one transaction.
- The domain lib depends on `papaparse`.

## Open

- **A subtype is free text in capitals.** The plan says subtypes are "pack-defined". Nothing
  checks an account's subtype against its pack's list yet, because packs do not publish one.
- **Moving an account to another parent** is not possible. It would change which balances roll
  up where, in every past period.
- **Merging two accounts.**
- **Checking the real Cameroon and UAE templates** with `instantiateTemplate`. The layering
  rules keep the packs out of this lib's tests; the pack conformance suite checks the same
  structural rules, and onboarding's end-to-end test (row 3.10) will instantiate both.
- **A role's expected account type.** Nothing stops `ar.trade` being put on an expense account.
  The registry of roles has no types.
