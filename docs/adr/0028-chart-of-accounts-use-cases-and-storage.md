# ADR 0028: The chart of accounts: use cases and storage

- **Status:** Accepted
- **Date:** 2026-11-29
- **Decided by:** Henson
- **Relates to:** ADR 0027 (the rules of a chart, which these use cases apply), ADR 0001 (ports,
  tenant isolation, the outbox), ADR 0020 (who may do what: the `Actor` the gateway establishes),
  ADR 0024 and 0025 (tenancy: the set-up lock and branches)

## Context

ADR 0027 gave the chart its rules, as pure functions that plan a change. This record covers the
second half of plan row 3.4 ⚑: what stores a chart and carries a plan out.

It is a money-path row, so the failure-path tests were written, reviewed and merged first
(PR 44): 169 tests against functions that threw and a table with columns only. This record
states the decisions those tests encode.

## Decision

### A use case reads, asks, plans and saves, in one unit of work

Every use case that changes a chart does the same four things inside one tenant transaction:

1. takes a lock on the business's chart, and reads the whole chart;
2. asks the ledger for the facts the rules need;
3. has `domain` plan the change;
4. saves the plan, and records it.

If any step fails, nothing remains: no account, no journal, no audit record.

**The lock is on the whole chart of one business.** The rules are about the chart as a whole (a
code is unique, a role sits on one account, a parent is not posted to), so two changes that are
each sound alone can break a rule together. The lock makes the chart that was checked the chart
that is changed. Charts change rarely, and a business never waits for another's.

### What the chart needs from elsewhere comes through ports

`core/accounts` imports no other service.

| Port            | What it gives                                                         | On the server                 |
| --------------- | --------------------------------------------------------------------- | ----------------------------- |
| `AccountLedger` | has postings? balance zero? post the reclass journal                  | `core/ledger` (rows 3.5, 3.6) |
| `ChartProfiles` | the country's template, its code pattern, the roles the products need | the pack and entitlements     |
| `BusinessGate`  | may this person be in the business now? is this branch open?          | `core/tenancy`                |
| `AccountsAudit` | where changes are recorded                                            | `core/audit`                  |

**Facts come from the ledger, never from the request.** Whether an account has postings and
whether its balance is zero decide what may be deleted, archived or given a first sub-account.

**The reclass journal is the ledger's to post.** When a first sub-account takes over a parent
that has postings, the use case asks the ledger to move the balance, inside the same
transaction, with the key `core:account:<new account id>:takeover`. It is asked for once, and
only when there is a balance to move. The chart never writes a journal line itself.

### Who may do what

| Use case                                                       | Permission         |
| -------------------------------------------------------------- | ------------------ |
| `listAccounts`                                                 | `accounts:view`    |
| `createChartFromTemplate`, `previewChartImport`, `importChart` | `accounts:create`  |
| `addAccount`                                                   | `accounts:create`  |
| `changeAccount`, `assignRole`                                  | `accounts:update`  |
| `archiveAccount`, `restoreAccount`, `deleteAccount`            | `accounts:archive` |

The owner needs none. One permission does not stretch to another. Restoring and deleting go
with archiving, since each undoes or completes it. While a business is being set up, the gate
lets only its owner in.

**Someone whose membership limits them to branches** must say which branch they act for, and it
must be one of theirs and open. Acting for a branch, they may add accounts only where the rules
let a branch add them, and change, archive, restore or delete only that branch's own. They
cannot make or import a chart or move a role: those are the whole business's. Listing shows them
what their branch sees and nothing else.

### A first chart is made once

From the country's template or from a CSV file, and only while the business has no account at
all. A template that lacks a role the products need is a mistake in the pack, and gives no
chart. An import is stored whole or not at all.

### Only listing runs offline

`listAccounts` is `offline: true`: a till choosing an account for a cash movement has the chart
from its last sync. It gives the same answers on in-memory storage and on PostgreSQL
(`CHART_PARITY_TRANSCRIPT`). Every change needs the server, because it needs the ledger.

### The table is a second wall

`accounts` is tenant-scoped, with row-level security and no exemption, and is reached through
`ScopedRepository`. The use cases apply the rules before anything is written; the constraints
hold whatever code writes to the table:

- one code per business, archived accounts included;
- one account per role per business;
- a parent that is an account of the same business (a foreign key on business and id together),
  which also refuses removing an account that has others beneath it;
- a role only on an active account that can be posted to and is not a branch's own;
- an archived account is not postable;
- a list of branches with a restriction and only with one; a branch's own account has no policy;
- a check on every field with a fixed set of values or a shape.

Rules about a whole chart (a parent is not postable, a sub-account has its parent's type) cannot
be said by a constraint and are the use cases' alone.

The owning branch and the allowed branches are not foreign keys: the branches table is
core/tenancy's, and no service reads another's schema. The gate answers whether a branch is
open, and only for branches newly added to a restriction, so a branch that closes later does
not make its accounts unchangeable.

Names are three columns (`name_en`, `name_fr`, `name_ar`), so they can be searched and sorted.

A large chart is stored parents first, in batches, so the parent key holds after every
statement.

### The audit trail carries codes, not names

Each change records who, what kind, the account's code, and which fields or which role moved.

## Consequences

- `core/accounts` is on the list that needs Henson's line-by-line review. The table definition
  becomes a migration in row 3.11.
- The 169 failure-path tests of PR 44 pass unchanged, apart from `it.failing` becoming `it`.
- `core/ledger` (rows 3.5 and 3.6) must provide `AccountLedger`, and its reclass journal must
  join the caller's transaction and honour the idempotency key.
- Whatever wires the server must provide `ChartProfiles` and `BusinessGate`. Until then the
  chart cannot be used outside tests.
- A new error code: `ACCOUNTS_ACCESS_DENIED`.

## Open

- **Events on the outbox.** Other services will want to know a chart changed. Nothing consumes
  events until row 3.11; this is owed there, as for identity and tenancy (ADR 0025).
- **Adding the accounts a newly turned-on product needs.** `proposeAccountsForRoles` exists in
  `domain`; the use case comes with entitlements (row 3.9).
- **The lock is coarse.** If charts of thousands of accounts come to be edited by many people
  at once, it will be felt. Nothing suggests that today.
- **Reading the whole chart for every change.** At the limit of 5,000 accounts that is one
  query of 5,000 rows. Acceptable for something done a few times a day.
- **Checking a role against the roles a business's country registers**, and a subtype against
  its pack's list (ADR 0027, open).
