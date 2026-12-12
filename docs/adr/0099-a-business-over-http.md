# ADR 0099: A business over HTTP, with a step-up for its legal details

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson chose the step-up for the legal name and the registration numbers. The
  points marked _proposed_ are defaults put forward in this PR, for Henson to confirm or change at
  review.
- **Relates to:** ADR 0024 (tenancy), ADR 0023 (the audit trail), ADR 0025 (settings), ADR 0064
  (core put together), ADR 0086 (step-up), ADR 0098 (setting a business up over HTTP).

## Context

A business could be created over HTTP (ADR 0098) and then neither seen nor changed. Its screens also
had no way to know what a country asks for. And ADR 0064 left a debt: the assembly connected only
identity to the audit trail, so nothing recorded that a business was created or changed.

## Decision

- **Routes:**

  | Route                           | Needs                        | What                                        |
  | ------------------------------- | ---------------------------- | ------------------------------------------- |
  | `GET /business`                 | being a member               | The business                                |
  | `PATCH /business`               | `business:update`            | Trade name, time zone, fiscal year, basis   |
  | `PATCH /business/legal-details` | `business:update`, a step-up | Legal name, legal form, registration        |
  | `GET /countries`                | a person signed in           | What each country served asks of a business |

- **The legal details are a route of their own**, because a step-up belongs to a route. They are
  printed on invoices and used for tax. The everyday route refuses them. The **legal form** goes
  with them _(proposed)_, as part of the same registration.
- **ID numbers are shown only to those who may change them** _(proposed)_: by default the owner.
  Others are told which are hidden. Which fields are ID numbers is the country pack's to say.
- **The confirmation names what changes, never a number**: the summary may go out in an email. It
  shows the new legal name and legal form, and the names of the registration details that change.
- **A change answers 204.** Answers are kept with their idempotency key, and the business holds ID
  numbers. A client reads the business again.
- **The registration is replaced whole**: a detail left out is taken away, so what was confirmed is
  what there will be.
- **Tenancy writes in the business's audit trail**: creating and changing a business, finishing its
  set-up, and its branches and warehouses. Which fields, never their values; with the step-up.

## Consequences

- **No settings route yet.** Tenancy stores settings (ADR 0025), but no product has declared one, so
  there is nothing to read or change. The routes come with the first setting, which says what they
  must check.
- The chart of accounts, the ledger and billing still record nothing in the trail. Each is connected
  with its own routes, the next parts of plan row 3.11. Until then, setting up the books and
  choosing products leave only tenancy's record of the step.
- Businesses created before this have no record of their creation in their trail. There are none in
  production.
- The gateway reads the prefixes from `@hk/contracts/core-api`, so it is deployed with core.
