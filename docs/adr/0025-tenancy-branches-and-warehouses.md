# ADR 0025: Tenancy: branches and the register of warehouses

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0003 (tenancy and row-level security), ADR 0020 (access: a membership can
  be limited to some branches), ADR 0024 (accounts and businesses; this is part 2 of row 3.3)

## Context

The plan's model is Account → Business → Branch → Warehouse (section 2). Onboarding has "the
main branch created by default" (section 8.1). Journal lines carry a branch, reports run per
branch or for the whole business (section 8.3), and document numbers may carry a branch's code,
"`INV-{BR}-{YYYY}-{#####}`" (section 14.4). `core` keeps the "warehouses (registry)"; the stock
in them belongs to the inventory product (section 4).

Identity already lets a membership be limited to a list of branches (ADR 0020), and takes the
branch ids on trust: until now nothing said which branches exist.

## Decision

### A branch has a name, a short code and a status

- The **code** is 2 to 8 characters, capitals and digits only, unique in the business. It is
  what `{BR}` in a document number stands for, so it is kept to what can be printed in a number
  and typed by hand.
- The **name** is unique in the business whatever the case.
- The **status** is `active` or `archived`. Nothing is ever deleted: records made in a branch
  keep pointing at it. An archived branch keeps its name and its code, so neither can be given
  to another branch.

### Every business has one main branch, from its first moment

`createBusiness` now creates the main branch in the same transaction as the business (called
"Main", code `MAIN`, unless its owner names it). There is exactly one, it can be renamed, and it
can never be archived: a business always has somewhere to work. The database keeps both rules
too (one main branch per business; a main branch is never archived).

The stored name "Main" is data the owner can change, not a label of the interface.

### A warehouse belongs to one branch and stays there

A warehouse has a name and a code, unique across the **whole business** and not per branch,
because a stock report names a warehouse without naming its branch. It does not move between
branches: moving stock is a transfer, which is the inventory product's.

A branch with a warehouse still open cannot be archived, so stock is never left in a place
nobody can reach. A warehouse does not come back into a branch that is itself archived.

No warehouse is created by default. A business that does not keep stock has none.

### Who may do what

- **Listing needs no permission.** A member sees the branches they may work in, and the
  warehouses of those branches. A member limited to some branches sees nothing of the others,
  and is told "not found" for them, never "not allowed".
- **`branches:manage`**: owner only by default. A branch is a place the business pays for (the
  price book meters branches), so opening one is the owner's decision.
- **`warehouses:manage`**: owner and manager by default.
- Someone who holds a `manage` permission but is limited to some branches manages only those.
- Everything goes through the same gate as part 1: while the business is in `SETUP`, its owner
  only.

### The branch of a request

`openBranch` is the check for the `X-Branch-Id` of a request: the branch exists, is active, and
is one the person may work in. Identity's `authorize` has already checked the id against the
membership's list; `openBranch` is what knows whether such a branch exists at all.

### "One name, one code" is decided by the database

The use case checks first, to give a clear answer in the ordinary case. The unique indexes
decide. The repository reads which index refused a row and answers with the matching error, so
two requests for one name at the same moment give one branch and one clear refusal, not a
duplicate and not a server error. A test sends four at once.

### Limits

50 open branches and 100 open warehouses per business. A plan may allow fewer; that is for
entitlements. Archived ones do not count, and restoring one takes a place like a new one.

## Consequences

- Two more tables need Henson's line-by-line review: `branches` and `warehouses`. Both are
  tenant-scoped; neither is on the list of global tables.
- `warehouses.branch_id` is not a foreign key, like the other references here: a branch is never
  deleted, and the use case checks the branch before a warehouse is added to it.
- Two new permissions, `branches:manage` and `warehouses:manage`. The manager's defaults gain
  `warehouses:manage`; no other built-in role's defaults change.
- `createBusiness` returns the main branch, and `BusinessesOptions` now takes the branch
  storage.
- Identity still stores a membership's branch ids without asking whether they exist. A branch
  id that names nothing admits nobody anywhere: `openBranch` refuses it.
- Changing a branch's code changes what new document numbers look like. Numbers already issued
  are not touched; that is for `core/documents` (row 3.9) to hold.

## Open

- **Events for other services.** Products will need to know about branches and warehouses. The
  rule is an outbox row in the same transaction as the change. Nothing in core's phase 3 writes
  events yet, because there is no consumer and no service to run the relay until row 3.11. It
  is owed for tenancy and identity together.
- **A branch's address, phone number and opening hours**, for receipts and the storefront.
- **A default warehouse** when a business turns the inventory product on: for inventory to
  decide.
- **Limits by plan**: entitlements (row 3.9).
- **Checking a membership's branch ids against real branches** when a member is added or an
  invite is sent.
