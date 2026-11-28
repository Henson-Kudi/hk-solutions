# ADR 0023: An audit trail for accounts

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0013 (the audit hash chain; this fills the gap it left open), ADR 0016
  (accounts), ADR 0017 (sessions), ADR 0018 (passkeys)

## Context

The plan says every create, update, delete, approval **and login** is recorded in the audit log.

ADR 0013 made the audit chain one per business, behind row-level security, and said: "Events
that belong to no business, such as a login before a business is chosen, have no home in this
design. `core/identity` decides where they go." ADR 0016 listed "audit events for account
actions" as owed.

A person signs in before choosing a business, may belong to several, or to none yet. Their
sign-ins, password changes and passkeys are not any one business's data.

## Decision

### Each account has a chain of its own

Account events go to a second table, `account_audit_events`, with one hash chain **per
account**. The chain code (`sealEvent`, `verifyChain`, `createAuditLog`) is the same one,
unchanged, and so is the hashed content: no new chain version.

Two alternatives were not chosen:

- **One chain for the whole platform.** Simplest, but every append takes the chain's lock, so
  every sign-in on the platform would queue behind every other. With a chain per account, a
  person's events queue only behind their own.
- **Filing account events in a business's chain.** Which business? A person may have several,
  and one business would then see when a person signed in to work for another.

### An account's chain is named with the fields a business's is

The chain code names a chain by `tenantId` and `businessId`, and both are part of what is
hashed. Rather than change that shape, an account's chain uses:

- `tenantId`: the nil UUID, `00000000-0000-0000-0000-000000000000`. Ids here are UUID version 7,
  so no tenant can have it.
- `businessId`: the account's id.

`accountAuditScope(userId)` builds it and `accountOf(scope)` reads it; nothing else should. The
field name is wrong for what it holds, and that is the price of not touching the chain: the
alternative was a new chain version and a second code path through the part of the system that
most needs to stay simple.

### The two stores refuse each other's scopes

`PgAccountAuditStore` accepts account scopes only and runs in a system transaction.
`PgAuditStore` (businesses) now refuses an account scope outright, even when the tenant context
carries the reserved id. A mix-up fails loudly; it cannot file a sign-in under a business or a
business's event under an account.

### The table is global, and write-once

`account_audit_events` has no tenant columns and no row-level security policy, for the reason
the identity tables have none (ADR 0016). It is listed in `AUDIT_GLOBAL_TABLES`. The app role is
refused UPDATE, DELETE and TRUNCATE on it (`accountAuditWriteOnceStatements`), as on
`audit_events`.

`user_id` is not a foreign key: the trail outlives the account.

### What is recorded

| When                                                     | Event                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| A phone number or email is verified                      | `update` `core.user`, which kind, whether it activated the account |
| A sign-in, by password, code or passkey                  | `login` `core.session`, the method                                 |
| A wrong password for an account that exists              | `login_failed` `core.user`, whether it locked                      |
| Signing out                                              | `logout` `core.session`                                            |
| Signing out everywhere                                   | `logout` `core.user`, how many sessions ended                      |
| A session ended because its refresh token was used twice | `logout` `core.session`, by the system                             |
| A password reset, changed, or set for the first time     | `update` `core.user`, how many sessions ended                      |
| A passkey added or removed                               | `create` / `delete` `core.passkey`                                 |

Every event is written in the transaction that makes the change, so there is no sign-in without
a record and no record of a sign-in that did not happen. Where the use case must commit before
it raises an error (a wrong password, a reused refresh token), the event is in the part that
commits.

Events carry ids, methods and counts. Never a phone number, an email, a name, a password, a
code or a token.

### What is not recorded, and why

- **Signing up.** Anyone can type a phone number into a form, and an abandoned sign-up is
  deleted. A trail starts when the person first verifies something: until then nobody has shown
  the account is theirs. Otherwise a write-once table could be filled from a sign-up form.
- **A sign-in attempt for an identifier with no account.** There is no account to file it
  under, and the identifier must not be written.
- **Attempts refused because the account is locked.** Only attempts that were counted are
  recorded, at most ten an hour for one account, so the trail cannot be filled by hammering at a
  locked account.
- **Renewing a session and checking an access token.** These happen on every request.
- **A wrong one-time code or a failed passkey check.** The first is already limited to five
  tries per code; the second often names no account. See "Open".

## Consequences

- One more table needs Henson's line-by-line review: `account_audit_events`, and the statement
  that makes it write-once.
- Every sign-in now also takes a per-account lock and writes one row. If the audit write fails,
  the sign-in fails.
- `AccountsOptions`, `SessionsOptions` and `PasskeysOptions` take an optional `audit`. A service
  that leaves it out records nothing; the composition root (row 3.11) must pass it.
- The table only grows. An event cannot be removed, which is the point, and it holds no
  personal data beyond the account's id. When an account is deleted its trail stays, pointing
  at an id that no longer resolves to a person.
- The business chains are untouched: same table, same content, same version.

## Open

- **Failed one-time codes and failed passkey checks** are not recorded. They would be useful to
  someone investigating an account, and need the same care about filling the trail.
- **Showing a person their own trail** ("recent activity on your account"): the data is there;
  the use case and the route are not.
- **Saving chain heads elsewhere**, so that events cut off the end of a chain can be noticed:
  ADR 0013 left it open for business chains, and it is as open for these.
- **Changes made to an account by the platform** (suspending it): there is no such use case
  yet. When there is, it records here as the system or a service.
