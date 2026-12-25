# ADR 0122: The routes of HK's staff accounts

- **Status:** Accepted
- **Date:** 2026-12-26
- **Decided by:** Henson, 2026-12-26 (the staff routes in two PRs, accounts first; an invitation
  goes by email; signing out under `/staff/auth`). The points marked _proposed_ are defaults put
  forward here, for Henson to confirm or change at review.
- **Relates to:** ADR 0017 (sessions and their tokens), ADR 0079 (why sign-in routes take no
  Idempotency-Key), ADR 0084 (a business's invitations, sent by message), ADR 0120 (HK's staff
  accounts), ADR 0121 (the admin gateway and its kinds of route)

## Context

ADR 0120 made the staff accounts and their use cases, and ADR 0121 the admin gateway in front of
core. Nothing yet let a member of staff sign in, join or manage staff over HTTP. Three things were
left open: the routes' paths, how an invitation's link reaches the person invited (the use case
answered with it), and where signing out goes, since the use case ends the session of an access
token that core never sees on a `staff` route.

## Decision

### The routes

Under `/staff`, as `CORE_STAFF_ROUTES` in `@hk/contracts/core-api` names them _(proposed)_:

| Route                                  | Kind           | Needs                     |
| -------------------------------------- | -------------- | ------------------------- |
| `POST /staff/auth/sign-in`             | `staff-public` | the email and password    |
| `POST /staff/auth/sign-in/second-step` | `staff-public` | a code or a backup code   |
| `POST /staff/auth/refresh`             | `staff-public` | the refresh token         |
| `POST /staff/auth/sign-out`            | `staff-public` | the access token          |
| `POST /staff/join/open`                | `staff-public` | the invitation's token    |
| `POST /staff/join/accept`              | `staff-public` | the token, password, code |
| `GET /staff/members`                   | `staff`        | `platform:staff.view`     |
| `POST /staff/members/:staffId/changes` | `staff`        | `platform:staff.manage`   |
| `GET /staff/invites`                   | `staff`        | `platform:staff.view`     |
| `POST /staff/invites`                  | `staff`        | `platform:staff.manage`   |
| `DELETE /staff/invites/:inviteId`      | `staff`        | `platform:staff.manage`   |
| `GET /staff/roles`                     | `staff`        | `platform:staff.view`     |
| `POST /staff/roles`                    | `staff`        | `platform:staff.manage`   |
| `PATCH /staff/roles/:roleId`           | `staff`        | `platform:staff.manage`   |
| `DELETE /staff/roles/:roleId`          | `staff`        | `platform:staff.manage`   |

- **`staff-public` routes take only the admin gateway's service token with its forward scope**;
  the merchant gateway, any other service and a staff token are refused (403).
- **`staff` routes take only a staff token** (ADR 0121). The permission is checked from the token
  and again by the use case from the role as it stands.
- **A token travels in the body, never in the address**, which would be logged: hence POST to open
  an invitation.
- **A change to a staff member is one route, `POST .../changes`**, with `role` (and the `roleId`),
  `suspend`, `reinstate` or `remove` _(proposed)_.

### An invitation goes by email

- **Core emails the link to the work email, and the answer never holds it** (decided by Henson).
  It proves the invitee holds the email, and the inviter cannot set up the account in their
  name. In English or French (`locale`), marked sensitive so it is never logged.
- **The email is sent after the invitation is stored, never inside its transaction.**
- **When it certainly could not go, the invitation is withdrawn**, and the answer is 503
  `STAFF_INVITE_NOT_SENT`, so the same email can be invited again at once _(proposed)_. When the
  provider timed out it may have gone: the invitation stays, and the answer says
  `delivery: unknown`. If it does not arrive, revoke it and invite again.
- **The first administrator's link is still printed by the command**, as ADR 0120 has it: it
  sends no email.

### Signing out

- **`POST /staff/auth/sign-out`, with the access token in the body** (decided by Henson), as a
  refresh takes the refresh token. The use case stays as it is.

### Statuses and repeats

- **A wrong email or password is 401 `STAFF_CREDENTIALS_INVALID`**, the same for both; **a lock is
  429 `STAFF_LOCKED`** with `Retry-After`; a session or link that is not live stays 401
  `STAFF_TOKEN_INVALID`.
- **No staff route takes an Idempotency-Key** _(proposed)_. The sign-in routes' answers hold
  tokens, which must not be stored (ADR 0079). The others are safe to repeat as they are: a repeat
  is refused with a code that says it was done (`STAFF_EMAIL_TAKEN` before any email goes,
  `STAFF_CHANGE_REFUSED`, `STAFF_ROLE_NAME_TAKEN`, `..._NOT_FOUND`), or sets the same values
  again. Each says why with `@IdempotencyExempt`.

## Consequences

- PR 3a, this ADR. PR 3b adds the staff routes of billing and entitlements (price books, moving a
  business to new prices, grants, HK's grace policy), each staff action written to that business's
  trail too (ADR 0120).
- A deployment needs email for staff invitations: without it, inviting answers 503.
- Resending an invitation is not built: revoke it and invite again.
