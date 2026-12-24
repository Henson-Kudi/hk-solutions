# core/staff

HK's own staff: who runs the platform, apart from every business. ADR 0120 has the decisions.

| Lib                          | Runs on    | Holds                                                                   |
| ---------------------------- | ---------- | ----------------------------------------------------------------------- |
| `@hk/core/staff/domain`      | anywhere   | Staff, roles, invitations, the lockout and session rules, change checks |
| `@hk/core/staff/application` | anywhere   | `createStaff`, ports, the in-memory store, the conformance suite        |
| `@hk/core/staff/infra-pg`    | the server | The eight staff tables, `createPgStaffStore`                            |

Core puts it together (`core.staff`), with identity's password hashing, codes and authenticator, and the platform trail
(`auditPlatformTrail`, over audit's `PgPlatformAuditStore`). The first administrator's invitation is made with
core's `start-platform.js` command: see apps/core's README. The routes come with the admin gateway.

## Joining

```ts
// On the server, once, while there is no staff at all:
const { token } = await staff.startPlatform({ email, name });
// Everyone after that is invited by someone holding platform:staff.manage:
const { token } = await staff.invite({ actor, email, name, roleId });

const { secret, uri } = await staff.openInvite({ token }); // add it to the authenticator app
const { backupCodes } = await staff.acceptInvite({ token, password, code });
```

- **Invitation only.** A link works for 72 hours, once, until revoked. Asked again before
  anyone joined, `startPlatform` makes the earlier link stop working.
- **The password and the authenticator are set in one step.** No staff account exists without
  both. Ten backup codes are shown once.

## Signing in

```ts
const { signInToken } = await staff.signIn({ email, password });
const tokens = await staff.completeSignIn({ signInToken, code }); // authenticator or backup code
const who = await staff.authenticate({ accessToken: tokens.accessToken }); // every request
```

- **The same answer for an unknown email and a wrong password**, and the same time taken.
- **Five wrong passwords, or five wrong codes, in an hour lock the account for an hour.** The
  attempt is counted before the secret is checked.
- **Each authenticator code works once**, and each backup code once.
- **A session ends twelve hours after it began.** The access token lasts ten minutes and is
  refreshed by a refresh token that works once. A refresh sent again within 30 seconds, its
  reply lost, is answered again; any later reuse ends the session.
- **What a role gives is read on every request**, so a change takes effect at once.

## Roles and changes

- **"HK administrator" holds every platform permission**, now and as the list grows. It is
  seeded and never changed or deleted.
- **Nobody gives more than they hold**: not in a role they make or edit, not in an invitation,
  not by changing someone's role. Nobody acts on someone whose role reaches further than theirs.
- **Nobody changes, suspends or removes themselves**, and the last active administrator is
  never suspended, removed or given another role.
- **Suspending, removing or changing someone's role ends their sessions.** Removed is for good;
  the email may be invited again.
- **A role anyone holds or held is kept**, removed staff included: it is part of their record. Only
  a role nobody ever held, and no open invitation gives, can be deleted.
- **A permission is checked twice**: in the token the admin gateway passes, and in storage.

## The platform trail

Every change, sign-in and sign-out is recorded through `PlatformTrail`: who, what, which. Never a
password, a code, a token or a secret.

## On PostgreSQL

The tables belong to no business: no tenant columns, no row-level security, listed in
`STAFF_GLOBAL_TABLES`, read only in a system transaction. What a race could break is locked:

- **the directory**: every change that could leave the platform without an administrator takes
  one advisory lock first, so two cannot both pass the check;
- **a pending sign-in, an authenticator, a session found by its refresh token, an invitation found
  by its token**: read `for update`, so two requests with one token are judged one after the other.

`schema.ts` becomes a migration, and needs Henson's line-by-line review.
