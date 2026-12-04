# ADR 0067: What the gateway asks core

- **Status:** Partly superseded by 0068
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0007 (internal tokens), ADR 0017 (sessions), ADR 0020 (access), ADR 0024
  (a business in set-up), ADR 0045 (entitlements), ADR 0065 (the frame of a server), plan
  section 13.1, plan row 3.11

## Context

The gateway holds no session and no membership. Plan section 13.1 has it, for each request:
authenticate the session through core, resolve the business and branch against the person's
memberships, check entitlements, then mint a 60-second token for the service behind it.

ADR 0017, 0020, 0024 and 0045 each wrote the use case that answers one of those. This ADR fixes
how the gateway asks, and what it is told when the answer is no.

## Decision

### The contract is a lib: `contracts/core-api`

The routes, the scopes and the shapes of each request and answer are in one lib that both sides
use. Core's routes validate with it; the gateway's client will be built from it.

### Two questions

| Question                     | Route                                  | Scope                            |
| ---------------------------- | -------------------------------------- | -------------------------------- |
| Whose session is this?       | `POST /internal/sessions/authenticate` | `identity.sessions:authenticate` |
| May this request go through? | `POST /internal/admissions`            | `core.admissions:check`          |

- **The first** is for a request that names no business: a person's list of businesses, their
  own account.
- **The second is one call for everything a request in a business needs.** Asked in this order,
  each by the service that owns the answer, and the first refusal is the answer:

  | Asked                                                                  | Refused with                                     |
  | ---------------------------------------------------------------------- | ------------------------------------------------ |
  | 1. Is the session live?                                                | 401 `IDENTITY_SESSION_INVALID`                   |
  | 2. Is the person a member, allowed in the branch the request names?    | 403 `IDENTITY_ACCESS_DENIED`                     |
  | 3. Is the business open to them (in set-up: to its owner only)?        | 403 `TENANCY_BUSINESS_IN_SETUP`                  |
  | 4. Does the business have the product, to write if the request writes? | 402 `PRODUCT_NOT_ENABLED` or `PRODUCT_READ_ONLY` |

  The answer is what the gateway puts in the token it mints: the person, the tenant, the
  business, the branch, whether they own it, and what they may do there now.

- The route only puts the four use cases in order. It decides nothing itself.

### Only the gateway may ask

- Both routes need a service token with their scope, and core lists those scopes for the gateway
  and for no other service. A person's token is refused, whatever it holds.
- They are POSTs, because they carry a person's access token, which must not be in a URL.
- **They change nothing**, so they are marked exempt from idempotency keys, with that reason.

### 401 and 402 have no kind of their own

A refusal of the business has a kind, and the kind decides the HTTP status. Two statuses have no
kind:

- **401** for a session that is not live and for a wrong password (ADR 0017 left this to this
  row). The gateway tells its client to sign in again.
- **402** for a product the business does not have, or may only read (ADR 0045).

Core's server has one table of the codes that get them (`STATUS_OF_REFUSAL`). Every other refusal
keeps the status of its kind.

### Sessions join what core is put together from

`@hk/core/assembly` now makes identity's sessions too, from the same parts as sign-up.

## Consequences

- **One call to core for each request in a business.** The gateway may keep an answer for a few
  seconds, and never past `accessExpiresAt`.
- A suspension, a removal, a change of role, a sign-out or a product that lapses is in force on
  the next question the gateway asks.
- **A branch is not checked for existence here.** Identity checks the branch a request names
  against the branches a member is limited to. Someone free to work in every branch, the owner
  above all, is let through with a branch that does not exist. Each use case that needs a branch
  asks tenancy whether it is open. Whether the door should ask too is an open question.
- Two of the refusals cannot yet be reached through core's own routes, so their tests arrange
  them in the database: a member who is not the owner (invitations have no route yet), and a
  product that has lapsed to read-only (which takes days).
- The gateway does not exist yet. Until it does, these routes are asked only by tests.

## Alternatives considered

- **Four routes, one per use case.** Rejected: three or four calls to core before every request
  is forwarded, on every request.
- **Let the gateway read core's database.** Rejected by ADR 0001: no service reads another's
  schema.
- **A signed access token the gateway can check alone.** Rejected by ADR 0017: signing out would
  take minutes to bite.
- **`GET` with the token in a header.** Rejected: the `Authorization` header already carries the
  gateway's own token, and a second one in a custom header is one more thing to keep out of
  logs.
- **Give domain errors an "unauthenticated" and a "payment required" kind.** Rejected for now:
  kinds are in the lib every device runs, for two statuses only a server answers with.
