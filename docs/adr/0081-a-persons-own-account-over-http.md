# ADR 0081: A person's own account over HTTP

- **Status:** Partly superseded by 0088 (`PUT /me/password` is a step-up action taking only the new password; `POST /me/password-code` is gone)
- **Date:** 2026-12-11
- **Decided by:** Henson
- **Relates to:** ADR 0017 (sessions), ADR 0018 (step-up left open), ADR 0022 (a fresh sign-in
  for a PIN), ADR 0079 (three kinds of request), ADR 0080 (`/auth` and `/me`), plan row 3.11

## Context

ADR 0080 put the routes that need a session and no business under `/me`, a prefix of the
`account` kind: the gateway asks core whose session a request carries, and forwards a person
token naming the person and the session (ADR 0079).

The use cases are written (`sessions.listSessions`, `signOut`, `signOutEverywhere`,
`accounts.changePassword`), with one gap. An account that signs in with codes only has no
password, so `changePassword` asked it for nothing: anyone holding one of its session tokens
could add a password, and with it a way in that outlives the session. ADR 0018 left "a fresh
proof for sensitive actions" open.

## Decision

Henson decided on 2026-12-11.

**1. The routes.** The person and the session are always the person token's; nothing in a body or
an address can name someone else.

| Route                      | What                                                  | Answer                     |
| -------------------------- | ----------------------------------------------------- | -------------------------- |
| `GET /me/sessions`         | the live sessions, this one marked `current`          | 200                        |
| `DELETE /me/sessions/:id`  | ends one of the person's sessions (another device)    | 204, also for another's id |
| `POST /me/sign-out`        | ends this session                                     | 204                        |
| `POST /me/sign-out-others` | ends every session but this one                       | 200, how many ended        |
| `PUT /me/password`         | changes the password, or sets a first one             | 204                        |
| `POST /me/password-code`   | sends the code that lets an account with none set one | 200, where the code went   |

`DELETE /me/sessions/:id` answers 204 for a session that is not the person's, and ends nothing:
the answer does not say whether the id exists.

**2. Setting a first password needs a code sent now.** `POST /me/password-code` sends a code to
the person's verified phone number, else their email; `PUT /me/password` takes it with the new
password. An account that has a password still gives the current one, and a code does not stand
in for it.

Rejected:

- **A session alone,** as before: a stolen token could add a password.
- **A sign-in in the last ten minutes,** as for the PIN (ADR 0022): anyone signed in for longer
  would have to sign out and in again to set a password.

**3. The code is a password-reset code.** It reuses the `password_reset` purpose, its messages
and its WhatsApp template. A purpose of its own would need a migration that drops and re-adds the
purpose check, new texts in English and French, and a template WhatsApp must approve. The message
says "reset" where the person is setting a first password.

**4. Which sessions end.**

- **Changing or setting a password** ends every other session of the person; the one that made
  the change stays.
- **Resetting a forgotten password** (`/auth/password-reset`, ADR 0080) still ends every session
  and answers 204; the person then signs in with the new password. Rejected: the reset signing
  in the device that made it.

**5. Idempotency.** None of the writes takes a key (ADR 0079 point 4). Ending a session that has
ended changes nothing; a code is limited by core; a repeated password change is refused, because
the current password or the code it gave no longer works.

## Consequences

- **"My businesses" is not here yet.** Access lists only the ids of a person's businesses; showing
  each with its name and status joins identity and tenancy, and has its own questions (a member
  of a business still being set up). It comes in its own PR.
- **A codes-only account's password code and a forgotten-password code are the same kind,** so
  asking for one replaces the other, and the resend limits count them together.
- **`sign-out-others` replaces a flag** on "sign out everywhere": this session and the others are
  two routes, each doing one thing.
