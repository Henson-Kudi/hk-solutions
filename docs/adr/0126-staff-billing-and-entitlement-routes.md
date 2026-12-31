# ADR 0126: The billing and entitlement routes of HK's staff

- **Status:** Accepted
- **Date:** 2026-12-31
- **Decided by:** Henson, 2026-12-26 (tenant and business in the path; a route on a business enters
  it before the idempotency layer) and 2026-12-31 (a move to new prices keeps its own
  transactions).
- **Builds on:** ADR 0120 (staff accounts and their permissions), ADR 0121 (the admin gateway),
  ADR 0124 (a staff member's keys inside a business), ADR 0125 (both trails in one transaction).
- **Differs from ADR 0125** on one point only: its last consequence expected every one of these
  routes to run in the business's transaction. A move to new prices does not (below).

## Context

HK's staff grant products, take grants back, move a business to a later price book, publish price
books and set HK's entitlement policy. The use cases exist (core/billing, core/entitlements); staff
had no way to reach them. Every write needs an Idempotency-Key, and a staff request carries no
business of its own.

## Decision

- **The routes** (`@hk/contracts/core-api`, `CORE_STAFF_BILLING_ROUTES`), all of kind `staff`
  behind the admin gateway:

  | Route                                                            | Use case         | Permission                       |
  | ---------------------------------------------------------------- | ---------------- | -------------------------------- |
  | `GET /staff/tenants/:tenantId/businesses/:businessId/claims`     | listClaims       | `platform:entitlements.view`     |
  | `POST …/grants`                                                  | grant            | `platform:entitlements.grant`    |
  | `DELETE …/grants/:claimId`                                       | revokeGrant      | `platform:entitlements.grant`    |
  | `POST …/price-moves`                                             | movePrices       | `platform:billing.price_books`   |
  | `POST /staff/price-books`                                        | publishPriceBook | `platform:billing.price_books`   |
  | `GET /staff/entitlement-policy`, `PUT /staff/entitlement-policy` | get / setPolicy  | `…entitlements.view` / `.policy` |

  The route checks the permission from the staff token; the use case checks it again.

- **Claims and grants run in the business's transaction.** A middleware after `internalAuth`
  enters the business's tenant context for a staff token on those routes, with both ids well
  formed. The idempotency layer then opens the business's transaction, the use case joins it, and
  the change, its key and both audit entries are saved together (ADR 0124, ADR 0125). Entering the
  business gives no permission.
- **A move to new prices keeps its own transactions** (`@Idempotent({ transactions: 'own' })`).
  Billing reads the price book and HK's policy in system transactions before it opens the
  business's, and the two kinds cannot be nested. It is safe: a move made again writes the same
  pending book and date, so nothing is saved or recorded twice, and a retry after a crash is
  answered with the subscription as it stands. Its key is still the staff member's own.
- **The business must be the tenant's.** Before any use case runs, core looks the business up in
  the tenant's context, where row-level security shows it only under its own tenant. A business
  the tenant does not have is refused with 404 (`TENANCY_BUSINESS_NOT_FOUND`) and nothing is
  written. Without this, a grant named a business that does not exist and was stored.
- **Price books and the policy** belong to no business: they run in a system transaction, one per
  request. A stale policy version is refused with 409.

## Consequences

- HK's admin web app (row 4.5) has every route it needs to manage a business's products and HK's
  prices.
- A new route on one business that should run in its transaction is added to the middleware's
  list. One that reads in system transactions first, as a move does, keeps its own.
