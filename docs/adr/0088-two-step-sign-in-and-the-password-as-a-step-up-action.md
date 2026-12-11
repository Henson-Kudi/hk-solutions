# ADR 0088: Signing in in two steps, and the password as a step-up action

- **Status:** Accepted. Built in two PRs: the two-step sign-in and the password reset with a
  second step first; then setting or changing the password as a step-up action.
- **Date:** 2026-12-11
- **Decided by:** Henson (the four choices below, 2026-12-11)
- **Relates to:** ADR 0017 (sessions and the lockout), ADR 0079 (auth writes exempt from
  idempotency), ADR 0080 (`/auth` and `/me`), ADR 0081 (a person's own account), ADR 0086
  (step-up), ADR 0087 (the authenticator app). Supersedes the line of ADR 0087's Consequences
  that says a session's sign-in method "gains `totp`", and, with the second PR, ADR 0081's
  body of `PUT /me/password` and its route `POST /me/password-code`.

## Context

ADR 0087 decided that a person with an authenticator signs in in two steps, that a password
reset needs a code from the app too, and that setting or changing the password is a step-up
action. It left how these look over HTTP and in the tables. Four choices changed what is built,
and Henson made them on 2026-12-11:

1. How a sign-in answers when a second step is needed.
2. How a session records that it had one.
3. What `PUT /me/password` still asks for once a step-up proves the person.
4. How the work is split.

## Decision

### A sign-in answers with an outcome

`POST /auth/sign-in/password` and `POST /auth/sign-in/code` answer 200 with
`outcome: "signed_in"` and the session's tokens, as before, or with `outcome: "second_step"`
and `secondStep: { token, expiresAt, methods }`. The client then calls
`POST /auth/sign-in/second-step` with the token and a code from the app or a backup code, and
gets the tokens. `POST /auth/sign-in/passkey` answers `outcome: "signed_in"` too, so every
sign-in has one shape; a passkey is two factors already and never asks for a second step.

A correct password is not an error, so it is not answered as one: a 401 would tell the gateway's
client to sign in again, and would show a right password as a failure in logs.

### The pending sign-in

The second step waits in a new global table, `pending_sign_ins`: the person, how the first step
was proved (`password` or `otp`), the device's name, a count of wrong codes, and when it expires.
The token is 256 random bits behind the prefix `hks_`, and only its SHA-256 is stored, as for
session tokens. It lives five minutes and works once. Five wrong codes end it, and the person signs
in again. Core's worker deletes it a day after it expires, the margin codes have (ADR 0073).

### Wrong codes count with wrong passwords

A wrong code at the second step counts in the lockout of ADR 0017: ten in an hour lock sign-in
with a password, and the second step, for an hour. The attempt is counted before the code is
checked, under the same per-person lock as a password, so codes sent at once are each counted.

The count is **not** cleared when the first step succeeds, only when the session starts.
Otherwise each right password would buy five more guesses at the second step. A sign-in code
adds nothing to the count; it costs a message each time.

### The password reset takes the second step in the same request

`POST /auth/password-reset` takes an optional `secondStepCode`. For a person with an
authenticator, a reset without one is refused with `IDENTITY_SECOND_STEP_REQUIRED`. That refusal,
and the count of a wrong code, happen only once the reset code is found right: a stranger who
knows a phone number learns nothing about the authenticator and cannot run up the count. A wrong
code is counted and recorded, and the reset code still works for another try. The code tool
gains one option for this: the step run after a code is accepted may ask for the code to be kept.

### A session keeps both factors

`sessions` keeps `method` (`password`, `otp` or `passkey`) and gains a nullable column
`second_step` (`authenticator` or `backup_code`). This only adds a column, so the migration needs
no DROP, and the record keeps the first factor that a method of `totp` would have lost. The list
of sessions under `/me/sessions` shows it.

### The password is a step-up action, and asks only for the new one

Built in the second PR. `PUT /me/password` becomes the step-up action `core.password.change`,
and its body is only the new password. The step-up already proves the person by their strongest
factor: a passkey, the app, the password and a code, or a code for an account with no password.
`POST /me/password-code` goes: step-up sends its own code. A person with a passkey who has
forgotten their password can still change it.

## Consequences

- A new global identity table, `pending_sign_ins`, and a new column, `sessions.second_step`, in
  migration 0009. Both need Henson's line-by-line review. The migration only adds.
- A new token kind with the prefix `hks_`.
- A new cleanup job, "expired pending sign-ins", in core's worker.
- Three new refusals: `IDENTITY_SECOND_STEP_REQUIRED`, `IDENTITY_SECOND_STEP_EXPIRED` and
  `IDENTITY_SECOND_STEP_INVALID` (with the tries left), each answered 422 like a wrong code. A
  lock is `IDENTITY_ACCOUNT_LOCKED`, 429 with Retry-After, as before.
- Clients read `outcome` on every sign-in answer.
- With the second PR, clients of `PUT /me/password` send only the new password, after a step-up,
  and stop calling `/me/password-code`. There are no clients yet.
