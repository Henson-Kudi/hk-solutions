# ADR 0100: Branches and warehouses over HTTP

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson asked for the next part of plan row 3.11. The rules are ADR 0024's, decided
  before. The points marked _proposed_ are defaults put forward in this PR, for Henson to confirm or
  change at review.
- **Relates to:** ADR 0024 (tenancy, its branches and warehouses), ADR 0097 (nobody acts on branches
  they do not have), ADR 0099 (a business over HTTP).

## Context

A business has had branches and warehouses in core since row 3.3, with no route to them.

## Decision

- **Routes**, the same five for each:

  | Route                              | Needs             | What                         |
  | ---------------------------------- | ----------------- | ---------------------------- |
  | `GET /branches`                    | being a member    | Those the person may work in |
  | `POST /branches`                   | `branches:manage` | Opens one                    |
  | `PATCH /branches/:branchId`        | `branches:manage` | Its name or its code         |
  | `POST /branches/:branchId/archive` | `branches:manage` | Closes it                    |
  | `POST /branches/:branchId/restore` | `branches:manage` | Opens it again               |

  `/warehouses` likewise, with `warehouses:manage`. Its list takes a `branchId`.

- **Lists give the open ones**, and the archived ones too with `?includeArchived=true`. They are not
  paged: a business has at most 50 open branches and 100 open warehouses.
- **Nothing is deleted.** Records keep the branch they were made in, so there is an archive and no
  DELETE.
- **No step-up** _(proposed)_. Archiving is undone by restoring, and the main branch cannot be
  archived. Opening a branch may raise the next bill, and by default only the owner may.
- **The register does not know the stock.** A warehouse can be archived with stock in it, as before:
  inventory owns the stock, and will say how it answers this when it is built (plan phase 6).

## Consequences

- Someone limited to some branches, given `branches:manage` by a role the business made, can open a
  branch and not see it: their membership does not list it. The owner adds it.
- The gateway reads the prefixes from `@hk/contracts/core-api`, so it is deployed with core.
