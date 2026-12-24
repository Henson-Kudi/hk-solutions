# ADR 0120: HK's staff accounts

- **Status:** Accepted
- **Date:** 2026-12-24
- **Decided by:** Henson, 2026-12-24 (separate staff accounts; a separate admin gateway; a password
  and the authenticator for every staff member; roles and permissions as full as a business's).
  The points marked _proposed_ are defaults put forward in this PR, for Henson to confirm or
  change at review.
- **Relates to:** ADR 0016 and ADR 0017 (a person's account and sessions), ADR 0020 (roles), ADR
  0023 (an account's trail), ADR 0045 and ADR 0049 (the `platform:*` permissions and the staff
  actor), ADR 0087 and ADR 0088 (the authenticator, the two-step sign-in, break-glass), ADR 0097
  (nobody gives more than they hold), ADR 0103 (the trail needs a staff actor)

## Context

HK runs the platform: it publishes price books, gives grants, sets the grace, and soon records
payments and its own VAT standing per country (plan rows 4.5 and 4.6). The use cases for the first
of these exist and check a staff actor, `{ staffId, permissions }`, but nobody can be one: there
are no staff accounts, no way to sign in as staff, and no record of what staff do.

## Decision

### Staff are not people of a business

- **A staff account is its own record** (decided by Henson), in its own tables, with its own
  sign-in. It is never a person of `core/identity`, and a staff session never opens a business.
  A stolen merchant sign-in can never become staff access, nor the other way round.
- **New libs, `core/staff/{domain,application,infra-pg}`**, that reuse identity's ports and
  adapters for what is the same: the password policy and Argon2id hashing, the authenticator
  (TOTP, sealed secrets, backup codes), token hashing and the lockout rules. Nothing is
  invented twice.
- **Staff reach core through a separate admin gateway** (decided by Henson; PR 2 of this work),
  which gives core the staff actor. This ADR covers the accounts it signs in.

### Signing in

- **By work email and password, then the authenticator** (decided by Henson): every staff member
  has the authenticator from their first sign-in, and there is no staff account without one. A
  backup code may stand in for the authenticator. No codes are sent by SMS or email to sign in.
  A passkey becomes required once the platform's domain is set (ADR 0085).
- **The two steps of ADR 0088**: the password gives a pending sign-in, which only the second step
  turns into a session. Five wrong passwords in an hour, or five wrong codes, lock the account
  for an hour _(proposed)_: stricter than a person's ten, as staff reach every business.
- **A staff session ends twelve hours after it began, whatever happens** _(proposed)_. Inside that,
  its tokens rotate as a person's do (ADR 0017): a short access token, refreshed by a refresh
  token that works once. Signing out, being suspended or removed, or a change of role ends every
  session of that staff member at once.

### Joining

- **By invitation only** _(proposed)_. A staff member who may manage staff invites a work email
  with a role. The link (`STAFF_INVITE_LINK_BASE#token`, 72 hours, once) is where the new staff
  member chooses a password and adds the authenticator, both in one step: the account is made
  only when both are there.
- **The first administrator is made by a command on the server** _(proposed)_, which works only
  while there is no staff member at all, prints an invitation link for the role "HK
  administrator", and is recorded in the trail. After that the command refuses.
- **Losing the authenticator is tier 3** (ADR 0087): another administrator resets it, and the top
  administrator is helped by the break-glass command. Neither is built here.

### Roles and permissions

- **Roles as full as a business's** (decided by Henson): administrators make, rename and change
  roles, each a set of `platform:*` permissions. A staff member holds one role.
- **The permissions are named in `@hk/contracts/permissions`** _(proposed)_, beside a business's:
  `platform:staff.view`, `platform:staff.manage`, `platform:tenants.view`,
  `platform:entitlements.view`, `platform:entitlements.grant`, `platform:entitlements.policy`,
  `platform:billing.price_books` and `platform:tax.manage`. A permission no use case checks yet
  is still named, so a role can be made ready for it.
- **"HK administrator" is seeded, holds every permission, and cannot be changed or deleted**
  _(proposed)_. There is always at least one active staff member holding it: the last one cannot
  be suspended, removed or given another role.
- **Nobody gives more than they hold** (as ADR 0097 has it for businesses): a staff member cannot
  make or change a role with a permission they do not have, nor give someone a role that has one.
  Nobody changes their own role, or suspends or removes themselves.
- **Suspending** stops sign-in and ends every session; a suspended staff member can be let in
  again. **Removing** is for good: the record stays for the trail, the sign-in does not.

### What staff do is on record

- **One platform trail** _(proposed)_, a hash chain of its own, kept in its own table and checked by
  the chain check like the others (ADR 0075). Every staff action goes in it with the staff
  member as its actor: signing in, invitations, roles, suspensions, and from PR 3 grants, price
  books and the policy. Never a password, a code, a token or a secret.
- **A staff action on a business** (a grant, a move to new prices) is also recorded in that
  business's trail, with a staff actor, so the business sees who at HK did it (ADR 0103). Built
  with the routes that do it.

## Consequences

- PR 1, in two parts: **1a** this ADR, the domain, the use cases, their in-memory adapters and
  conformance suites; **1b** PostgreSQL, the migration, the first-administrator command and core's
  assembly. PR 2 the admin gateway; PR 3 the staff routes; PR 4 HK's VAT standing per country.
- The deploy needs `STAFF_INVITE_LINK_BASE` from 1b, and the command run once, by two operators,
  as ADR 0087 asks of break-glass.
- `core/staff` needs Henson's line-by-line review, as identity's security code does; 1b's
  migration does as every migration does.
