# ADR 0068: Admission checks the branch a request names

- **Status:** Accepted
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0067 (what the gateway asks core; this closes its open point), ADR 0020
  (access), ADR 0025 (branches and warehouses), plan section 13.1

## Context

ADR 0067 left one thing open. Identity checks the branch a request names against the branches a
member is limited to. An owner is limited to none, and identity does not know which branches
exist. So an owner who sent a branch id that did not exist was let through, and the gateway
would have put that id in the token it mints.

Each use case that needs a branch already asks tenancy, so nothing was written to a branch that
is not there. The question was whether the door should ask too.

Henson decided on 2026-12-04: **a request may only name an open branch of the business.**

## Decision

- The admission asks one more question, after "is the business open to them" and before "does the
  business have the product": **is the branch the request names an open branch of the business?**
- Tenancy answers it with a use case it already had, `openBranch`. No rule was written for this.
- **A branch that does not exist, belongs to another business, or is archived gets one answer:
  404 `TENANCY_BRANCH_NOT_FOUND`.** That is tenancy's own code for all three, so that nobody
  learns from the answer which it was.
- A request that names no branch is not asked.

The order is now: session (401), member and their branches (403), business open (403), branch
(404), product (402).

## Consequences

- The token the gateway mints never carries a branch that is not an open branch of the business.
- **An archived branch cannot be "worked in" at all**, not even to read. Its history is read
  through the business's own lists and reports, which take a branch as a filter.
- One more question to tenancy for a request that names a branch.
- ADR 0067's status becomes "Partly superseded by 0068".

## Alternatives considered

- **Refuse a branch that does not exist, admit an archived one.** Rejected by Henson: nobody works
  in an archived branch, and reading it does not need to be "in" it.
- **Leave it to each use case.** Rejected: the gateway's token would carry an id that means
  nothing.
- **A new answer for "archived".** Rejected: tenancy already gives one answer for a branch that
  is missing, archived, or not the person's, on purpose.
