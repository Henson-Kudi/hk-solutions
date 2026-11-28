# core/accounts

The chart of accounts of a business: its accounts, how they nest, which of them products post
to, and how branches may use them. Plan sections 8.2 and 8.3.

> **Status: implemented, not yet wired.** This is a money-path row (plan row 3.4 ⚑). The
> failure-path tests of each half merged before its code (PRs 42 and 44) and now pass. Nothing
> calls it yet: the server must first provide the ledger (rows 3.5, 3.6), the profile and the
> business gate. Decisions and their reasons: `docs/adr/0027` (the rules) and `docs/adr/0028`
> (the use cases and the storage).

Changes here need Henson's line-by-line review.

## What is here

| Lib      | Runs on              | What it holds                                                |
| -------- | -------------------- | ------------------------------------------------------------ |
| `domain` | API, desktop, mobile | The account, the rules of a chart, and every change, planned |

## Using it

Every change is planned by a pure function: it takes the chart and what is wanted, and returns
the accounts to save or the reason it cannot be done.

```ts
const plan = planNewAccount(
  chart,
  { id, code, name, parentId, takesOverParent },
  {
    codePattern: pack.chart.codePattern,
    parentHasPostings, // from the ledger
  },
);
if (!plan.ok) throw plan.error;
// Save plan.value.account and plan.value.parentAfter together. If plan.value.takeover says
// reclassBalance, the ledger posts the reclass journal in the same transaction.
```

Others: `planAccountChange`, `planRoleAssignment`, `planArchive`, `planRestore`, `planDelete`,
`instantiateTemplate`, `missingRoles`, `proposeAccountsForRoles`, `parseChartCsv`,
`planChartImport`, `judgePosting`, `isVisibleInBranch`, and `findChartIssues`, which checks a
whole chart against every rule.

## The rules the tests pin down

**An account**

| Rule                                                                      | Refused with                 |
| ------------------------------------------------------------------------- | ---------------------------- |
| A code is up to 20 letters and digits, unique in the business             | `CODE_INVALID`, `CODE_TAKEN` |
| A code follows the country's pattern, where its framework imposes one     | `CODE_PATTERN`               |
| A name has English and French                                             | `NAME_INVALID`               |
| A sub-account has its parent's type                                       | `TYPE_DIFFERS_FROM_PARENT`   |
| A type never changes                                                      | `TYPE_FIXED`                 |
| A sub-account of an account kept in one currency is kept in that currency | `CURRENCY_INVALID`           |
| The currency of an account with postings does not change                  | `CURRENCY_FIXED`             |
| Sub-accounts nest at most 12 deep; a chart holds at most 5,000 accounts   | `TOO_DEEP`, `CHART_INVALID`  |
| A locked account's code and subtype are fixed, and it cannot be removed   | `LOCKED`                     |

**Parents and leaves**

| Rule                                                                             | Refused with        |
| -------------------------------------------------------------------------------- | ------------------- |
| Only an account with no active sub-account can be posted to                      | (see posting below) |
| The first sub-account of an account that has postings must take over its balance | `PARENT_NEEDS_HEIR` |
| The first sub-account of an account that holds a role must take over the role    | `PARENT_NEEDS_HEIR` |
| Only a first sub-account can take anything over                                  | `HEIR_NOT_NEEDED`   |
| A sub-account cannot be added under an archived account                          | `PARENT_ARCHIVED`   |

**Roles**

| Rule                                                                 | Refused with          |
| -------------------------------------------------------------------- | --------------------- |
| A role is one of the registered system roles                         | `ROLE_UNKNOWN`        |
| A role sits on one active account with no sub-accounts               | `ROLE_NEEDS_POSTABLE` |
| An account holds one role                                            | `HOLDS_ROLE`          |
| A role on a locked account is not moved by hand                      | `ROLE_LOCKED`         |
| A role the business's products need is never left without an account | `ROLE_REQUIRED`       |
| A role never sits on an account a branch added for itself            | `BRANCH_NOT_ALLOWED`  |

**Archiving and deleting**

| Rule                                                         | Refused with        |
| ------------------------------------------------------------ | ------------------- |
| An account is archived only with a zero balance              | `BALANCE_NOT_ZERO`  |
| An account that holds a role is not archived or deleted      | `HOLDS_ROLE`        |
| An account with active sub-accounts is not archived          | `HAS_CHILDREN`      |
| An account with postings is never deleted                    | `HAS_POSTINGS`      |
| An archived account is not restored under an archived parent | `PARENT_ARCHIVED`   |
| …nor under a parent that has since come into use on its own  | `PARENT_NEEDS_HEIR` |

**Branches (section 8.3)**

| Rule                                                                                | Refused with            |
| ----------------------------------------------------------------------------------- | ----------------------- |
| A restricted account lists at least one branch; no other policy has a list          | `BRANCH_POLICY_INVALID` |
| A restricted account takes postings only from the branches it lists                 | posting: `branch`       |
| A branch's own account takes postings only from that branch                         | posting: `branch`       |
| A policy covers everything beneath the account                                      | posting: `branch`       |
| A hidden account is out of a branch's view, but still takes that branch's postings  | (not refused)           |
| A branch adds accounts only beneath an account open to branch sub-accounts          | `BRANCH_NOT_ALLOWED`    |
| A branch changes only the accounts it added for itself                              | `BRANCH_NOT_ALLOWED`    |
| A branch's own account has no branch policy of its own                              | `BRANCH_NOT_ALLOWED`    |
| An account is not closed to branch sub-accounts while branches have some beneath it | `BRANCH_POLICY_IN_USE`  |

**Posting a line** is refused for an account that does not exist (`not_found`), is archived
(`archived`), has sub-accounts (`not_postable`), is not the branch's to use (`branch`), or is
kept in another currency (`currency`).

**A chart from a template or a file** is refused whole when it breaks any rule above
(`CHART_INVALID`, `IMPORT_INVALID` with the line), and an imported chart is refused when a role
the business's products need is left without an account (`IMPORT_ROLES_UNMAPPED`).

## Decisions these tests make

- **What "takes over" means.** When an account that is in use gains its first sub-account, that
  sub-account takes the parent's balance (by a reclass journal, so history is unchanged) and its
  role, in one step. This follows the decision in ADR 0011: a merchant may add sub-accounts
  under any account, and the role must stay usable.
- **A hidden account still takes a branch's postings.** `HIDDEN_IN_BRANCHES` keeps tax control
  and equity accounts out of what branch staff see and choose from. It cannot stop postings: a
  branch's sale posts its VAT to the tax control account.
- **An account that holds a role cannot be archived or deleted.** The role is moved first.
- **Type never changes; code and subtype of a locked account never change.**
- **An imported chart is never locked.** It is the business's own.
- **CSV columns:** `code`, `name` (or `name_en` and `name_fr`), `type`, and optionally `parent`,
  `subtype`, `role`, `currency`; comma or semicolon between them.

## Tests

```sh
nx test core-accounts-domain
```

The tests use a made-up chart and a made-up template (`test-chart.ts`), so a real country's
chart can change without changing them.

`*.failure.spec.ts` are the failure-path tests, merged before the code. Do not edit one to make
code pass: if one looks wrong, stop and raise it.

## Use cases and storage

`application` holds the use cases, `infra-pg` the `accounts` table and its repository.

| Use case                                                       | Permission         | Offline |
| -------------------------------------------------------------- | ------------------ | ------- |
| `listAccounts`                                                 | `accounts:view`    | yes     |
| `createChartFromTemplate`, `previewChartImport`, `importChart` | `accounts:create`  | no      |
| `addAccount`                                                   | `accounts:create`  | no      |
| `changeAccount`, `assignRole`                                  | `accounts:update`  | no      |
| `archiveAccount`, `restoreAccount`, `deleteAccount`            | `accounts:archive` | no      |

The owner needs no permission. A use case reads the chart, asks the ledger for the facts the
rules need, has the change planned by `domain`, and saves the plan, all in one unit of work.

```ts
const chart = createChartOfAccounts({
  accounts: new PgAccountRepository(tables),
  unitOfWork: createPgAccountsUnitOfWork(database),
  ledger,
  profiles,
  gate,
  audit,
  newId,
});
const { account, takeover } = await chart.addAccount({
  scope,
  actor,
  account: { code: '4111', name, parentId, takesOverParent: true },
});
```

For tests and offline use: `createInMemoryAccountsStore()`, and the stand-ins
`createFakeAccountLedger`, `createFixedChartProfiles`, `createFakeBusinessGate` and
`createRecordingAccountsAudit`. A new storage must pass `accountRepositoryConformance`,
`accountRepositoryFailureConformance` and `runChartParityScenario`.

What the chart needs from elsewhere comes through ports, so this lib imports no other service:

| Port            | What it gives                                                         | On the server                     |
| --------------- | --------------------------------------------------------------------- | --------------------------------- |
| `AccountLedger` | has postings? balance zero? post the reclass journal                  | `core/ledger` (rows 3.5, 3.6)     |
| `ChartProfiles` | the country's template, its code pattern, the roles the products need | the country pack and entitlements |
| `BusinessGate`  | may this person be in the business now? is this branch open?          | `core/tenancy`                    |
| `AccountsAudit` | where changes are recorded                                            | `core/audit`                      |

### What the failure-path tests pin

`application/src/lib/chart.failure.spec.ts`, `application/src/lib/conformance.ts` and
`infra-pg/src/lib/pg-accounts.failure.spec.ts`.

1. **Who may ask.** Each use case needs its own permission; one does not stretch to another.
   While a business is being set up, only its owner gets in.
2. **Someone limited to branches** must act for a branch of theirs. They cannot make or import
   a chart or move a role, and can change, archive, restore or delete only their branch's own
   accounts. They are never shown what their branch does not see.
3. **A refusal leaves nothing behind**: no account, no reclass journal, no audit record. This
   includes the ledger refusing the reclass journal half-way through a takeover, and the audit
   log being down.
4. **The facts come from the ledger**, not from the request: postings and balances.
5. **The reclass journal** is asked for once, from the parent to the sub-account that takes
   over, only when the parent has postings, with the key `core:account:<new account id>:takeover`.
6. **A first chart is made once.** A second template or import is refused, also when two
   arrive at the same moment.
7. **One change to a chart at a time.** Two requests at once cannot both take a code, both be
   the first sub-account of a parent, or leave a role on two accounts.
8. **An account is restricted only to open branches of the business.**
9. **The audit trail carries codes and choices, never a name.**
10. **The table is a second wall.** Whatever code writes to it: one code and one role per
    business, a parent in the same business, no removing a parent with accounts beneath it, a
    role only on an active postable account that is not a branch's own, and a check on every
    field with a fixed set of values. Row-level security keeps businesses apart, with no
    exemption.
11. **A stale version is refused** (`ACCOUNTS_CHANGED_MEANWHILE`), in the use cases and in the
    storage.

### Not here yet

- Events on the outbox for other services: nothing consumes them until row 3.11, as for
  identity and tenancy.
- Adding the accounts a newly turned-on product needs (`proposeAccountsForRoles` exists in
  `domain`; the use case comes with entitlements, row 3.9).
- The HTTP layer and the migration (row 3.11).
