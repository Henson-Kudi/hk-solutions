# ADR 0086: Step-up for sensitive actions

- **Status:** Accepted; partly superseded by 0089 (the request fingerprint is keyed)
- **Date:** 2026-12-11
- **Decided by:** Henson (the design, and every hardening point below, on 2026-12-11)
- **Relates to:** ADR 0017 (sessions and the password lockout), ADR 0018 and ADR 0085 (passkeys),
  ADR 0022 (the approval PIN; partly superseded), ADR 0066 (idempotency for a handler that opens
  its own transactions), ADR 0067 and ADR 0079 (what the gateway asks core; the three kinds of
  route)

## Context

Some actions are worth more than a session: changing someone's role, removing a member, changing
the phone number or email an account is recovered by, and later sensitive accounting actions. A
stolen session, or a script running in a signed-in browser, should not be enough to do them.

The usual answer is "sudo mode": prove who you are again, and every sensitive action is open for
a few minutes. Henson chose a stronger one (2026-12-11): **each proof is for one action, with one
payload**. The person sees what they are approving, proves it is them, and receives a token that
does that and nothing else.

Two facts of the code shape the design:

- Every write already carries an `Idempotency-Key`, and `@hk/platform/idempotency` already takes a
  fingerprint of each request (SHA-256 over the operation and its params, query and body in
  canonical JSON), refuses a key reused for a different request, and releases the key when the
  handler fails so the request can be tried again.
- The gateway's admission already knows the session (`admission.sessionId`), but the user token it
  mints for a business route leaves it out.

## Decision

### The flow

1. **Start** (`POST /me/step-up`, as the person). The client says which action it is about to
   take, in the business or in the account, and gives the request exactly as it will send it:
   `params`, `query`, `body`, and the `Idempotency-Key` it will use. Core:
   - checks the action type is registered, and that the person may take it now (the permission,
     in the business it names) — an early answer, not the real check;
   - takes the request's fingerprint, with the function the idempotency layer uses;
   - writes a summary of what will happen, from the request, in the person's language: "Give
     Ada the role Accountant in Ada Boutique". The client shows this, not a text of its own;
   - says which ways of proving it the person has (below), and starts the strongest one.
2. **Prove** (`POST /me/step-up/:id/verify`). The person answers with a passkey, a code from an
   authenticator app, or a password and a code sent to them. Core checks it, and returns a
   **step-up token**.
3. **Act.** The client sends the action's request with the token in a `Step-Up-Token` header, and
   the same `Idempotency-Key`. The service checks the token, then runs the action.

### What the token is bound to

The token is signed by core (ES256, as the internal tokens) and names:

- the person, the session, and the business when the action has one;
- the action type, and the service it is for (its audience);
- the request's fingerprint, and its `Idempotency-Key`;
- an expiry two minutes after it is issued.

The service refuses it unless every one of these matches the request in front of it: the user
or person token's session and business, the route's declared action type, the fingerprint the
idempotency layer takes of this very request, and its key. The client never sends a hash: a
token for one payload cannot carry another.

The user token gains the session's id (`sessionId`), which the admission already has, so that a
business route can compare it. The session is bound, rather than a device: a session belongs to
one device, and HK has no register of devices.

### Used once, and tried again after a failure: through the idempotency key

The token's single use is the idempotency key's:

- The action runs at most once for a key. A second request with the same key and token gets the
  stored answer, and does nothing.
- A different key is refused: the token names its key.
- If the action fails, the idempotency layer releases the key (as it does today), so the same
  request, key and token can be sent again, until the token expires.
- The key's record is written in the service's own schema, in the action's transaction, or under
  the lease of ADR 0066 for a handler that opens its own. No other store of used tokens is
  needed, and no service reads another's schema.

So every step-up action must be `@Idempotent`. A route declared for step-up that is exempt from
idempotency fails at start.

### How a person proves it: the strongest way they have

In this order (Henson, 2026-12-11):

1. **A passkey.** It cannot be phished, and the device checks the person. The challenge is new,
   lists only the person's own passkeys, and is kept in the step-up's own row, not with the
   sign-in challenges: it is used up with the start, and a sign-in challenge cannot be used for
   it. One wrong passkey answer ends the start.
2. **A code from an authenticator app (TOTP).** Not built yet; ADR 0087 decides it, with account
   recovery.
3. **The password and a code** sent to a verified phone number or email.

**No downgrading.** A person who has a passkey must use a passkey (or, once built, their
authenticator); they are not offered the password. An attacker who has the session chooses
nothing. A person who has lost their stronger factor goes through recovery (ADR 0087), not
around it.

A person with no password (signed up by code) proves it with a code alone until ADR 0087 settles
whether passwords stay.

### Limits

- A start lives five minutes; a token two.
- Five wrong answers to one start end it. Wrong answers are also counted for the person, with the
  lockout function of ADR 0017: five in fifteen minutes lock step-up for fifteen.
- At most a few starts waiting per person (five), so nobody fills the table: a sixth ends the
  oldest.
- A start that sends a code counts against the same limit as every other code (three in ten
  minutes). A code that cannot be sent leaves no start behind.
- The answer is counted, in a transaction that commits, before the proof is looked at; the row
  is locked while it is counted, so answers sent together each take a place. The proof itself is
  checked outside any transaction. The password and the code are both checked, whichever is
  wrong, so the time taken does not tell which.
- Two right answers sent together: only the one that removes the start gets a token.

### A route declares it; it does not build it

```ts
@Patch(CORE_MEMBER_ROUTES.role)
@RequirePermission('members:manage')
@RequireStepUp('core.members.change_role')
@Idempotent({ transactions: 'own' })
```

- `@RequireStepUp` and its guard live in `@hk/platform/internal-auth`, beside the other
  requirements, so every service checks step-up the same way.
- The action types are **registered in the contracts**: for each, the service, the method and
  route, the request's schema, what the summary says, and its rules. A service refuses to start
  if a route names a type that is not registered, or is registered for another route. A typo is
  a failed start, not a silent skip.
- The same check at start lists the routes declared for step-up that are not `@Idempotent`, and
  the registered actions no route declares. The guard's refusals (no token, another payload,
  key, session, business or action, an expired or forged token) are tested once in
  `@hk/platform/internal-auth`, and over HTTP on a real route in core.
- The permission is still checked when the action runs. A step-up adds to permissions; it never
  replaces one.
- The token travels in a header, never in an address, and is never logged.
- Signing out, or a password change that ends sessions, kills a token with its session: the
  gateway refuses a request on a dead session before the token is looked at.

### The approval PIN becomes the second way of using this

ADR 0022's approval (a manager types their PIN on a cashier's till) is the same shape with
another person proving it. When the till work builds it, it uses this mechanism with the
approver as the one who proves, and the token names them. Until then, this ADR covers only a
person proving it is themselves. ADR 0022's `approve` returning an approval for the product to
record is superseded by this; its PIN rules (six digits, Argon2id bound to the membership,
lockouts, offline use) stand.

### Audit

Starting (`create`), a right answer (`approve`) and a wrong one (`reject`, with how many answers
the start has had) are written to the account's audit chain, entity `core.step_up`, with the
action and the factor. The first actions are on the account, so the account's chain is where
they belong. When the first business action is registered, its steps go to the business's chain
as well, and the action's own record names the step-up it used. Neither a token, a code nor a
password is ever written.

## Consequences

- Changes on Henson's line-by-line list: `@hk/platform/internal-auth` (the user token's
  `sessionId`, the step-up token and its guard, the check at start) and core's migration
  `0007_add_step_up_tables` (`step_up_starts`, `step_up_lockouts`). The worker clears starts a day
  after they expire, as it does codes.
- Core signs with a key of its own, `IDENTITY_STEP_UP_SIGNING_KEY`, not the gateway's, and checks
  its own routes with the public half. Every other service that has step-up actions is given
  that public half.
- The gateway puts the session's id in the user token, and passes `Step-Up-Token` on.
- The first actions are adding and removing a passkey (`core.passkeys.add`,
  `core.passkeys.remove`): a stolen session must not leave a way back in. ADR 0087 adds the
  other account-security actions. Changing a member's role, removing a member, and changing the
  phone number or email of an account come with their routes. Each product proposes its own in
  its plan row; Henson decides the list.
- Step-up needs the server. An action a device takes offline cannot use it; the approval PIN is
  the offline answer.
- Clients show core's summary before asking for a passkey or code.

## Not decided here

- The authenticator app, recovery, and whether passwords stay: ADR 0087.
