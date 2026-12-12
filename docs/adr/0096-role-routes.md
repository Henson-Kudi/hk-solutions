# ADR 0096: The roles of a business over HTTP, and the first step-up in a business

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: role routes first and member routes in the next PR; a step-up
  for changing a role, and none for listing, creating or deleting one). The points marked
  _proposed_ are defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0020 (roles and permissions), ADR 0079 (the gateway's three kinds of
  request), ADR 0086 (step-up, whose audit rule for business actions this builds), ADR 0094
  (roles that require a passkey or the authenticator app).

## Context

Roles and their rules have existed since ADR 0020, with no way to reach them over HTTP. Changing a
role changes at once what everyone who holds it may do, so a session left open or stolen should
not be enough. It is also the first step-up action inside a business. ADR 0086 said what comes
with that: its steps go to the business's audit trail too, and the action's own record names the
step-up it used. Neither was built, because every action so far was on a person's own account.

## Decision

- **Routes**, under `/roles`, a prefix of the `business` kind:

  | Route                   | Permission     | Step-up             |
  | ----------------------- | -------------- | ------------------- |
  | `GET /roles`            | `roles:view`   | no                  |
  | `POST /roles`           | `roles:manage` | no                  |
  | `PATCH /roles/:roleId`  | `roles:manage` | `core.roles.update` |
  | `DELETE /roles/:roleId` | `roles:manage` | no                  |

  Creating needs none because a role does nothing until someone is given it. Deleting needs none
  because a role someone holds cannot be deleted. The three writes take an `Idempotency-Key`.

- **The rules stay in the use cases.** The permission is checked from the token and again from the
  member's role as it stands. Nobody makes, changes or deletes a role that allows more than they
  may do themselves, and the owner's role never changes. A step-up adds to these; it replaces none.
- **A role is shown as it works.** The owner's permissions are stored as an empty list, because the
  owner may do everything. The answer lists everything there is, so that a screen does not show the
  owner as someone who may do nothing.
- **The summary says what changes**, compared with the role as it is now: "Change the role
  “Cashier” in Ada Boutique: allow roles:view; no longer allow pos_sessions:refund". It leaves out
  what stays the same. It shows only permissions that exist, so a client cannot put words of its
  own in front of the person. A role of another business is not named.
- **Permissions are shown by their names in the registry** _(proposed)_, such as `roles:view`,
  until the shared i18n catalog has words for them (plan phase 4).
- **The step-up token carries the step-up's id**, in a claim `sup` that is required. A handler reads
  it with `@CurrentStepUp()` and passes it to the use case, whose audit record names it.
- **Each step of a business step-up is written to the business's trail** as well as the person's:
  started, proved, or answered wrongly. The two trails are in different units of work, so the
  business's line comes just after the person's. The line for a right answer is written before the
  token is signed: if it cannot be written, there is no token, and the person starts again.
- **Core does not start** when a business action is registered and the trail or the permission check
  is not connected.

## Consequences

- The gateway reads the prefixes from `@hk/contracts/core-api`, so it is deployed with core for
  `/roles` to be reachable. Core both signs and checks its step-up tokens. A token signed by the
  old version, good for two minutes, is refused by the new one, and the person confirms again.
- The member routes come next: changing a member's role and removing a member take a step-up, with
  what is built here.
- The roles and team screen is plan row 4.3b. It translates a built-in role by its `key`.
