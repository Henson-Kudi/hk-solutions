# ADR 0095: Setup-only sessions over HTTP, and the security step of onboarding

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: a setup-only session that can only set one up and sign out;
  no step-up for a setup-only session within ten minutes of signing in; a `security` step before
  the business; the waiver stays with setup-only sessions; the last strong factor of someone who
  must have one cannot be removed). How it is built is put forward in this PR, for Henson to
  review.
- **Relates to:** ADR 0094 (the rule; this is its second part), ADR 0079 (the gateway's three kinds
  of request, and person tokens), ADR 0086 (step-up), ADR 0055 (onboarding).

## Context

ADR 0094 decided who must have a passkey or the authenticator app, and made core say of each
session whether it is setup-only. Nothing was refused yet. This part refuses.

## Decision

- **In a business: refused at admission.** Core answers the gateway's admission question with
  `IDENTITY_STRONG_FACTOR_REQUIRED` (403), right after it has said whose session it is and before
  it looks at the business. The gateway passes it on. No route of a product is reached.
- **On the person's own account: refused by core's guard.** The gateway knows prefixes, not
  routes, so it does not choose. It puts what core said of the session in the person token
  (`suo`), and `InternalAuthGuard` refuses a setup-only person, with the same code, on every route
  not marked `@AllowSetupOnly()`. The mark goes on a handler, never on a controller: a route added
  later is closed until someone opens it by name. A person token that does not carry the claim is
  refused, so leaving it out cannot open anything.
- **What is open:** the passkey list, its registration options and adding one; the
  authenticator's status, set-up, check and turning on; starting and proving a step-up; signing
  out of this session. Everything else under `/me` is closed, the list of businesses and accepting
  an invite included.
- **The step-up, waived.** A service may give its guard a `waive` function, asked only when a
  request carries no step-up token. Core's says yes to a setup-only session, at most ten minutes
  after it was signed in, for `core.passkeys.add` and `core.authenticator.turn_on`, and to nothing
  else. The log says `step-up waived`, with the action. A token that is sent is always checked.
  After ten minutes the step-up is asked for as usual, and a setup-only session may take it.
- **One factor ends it.** Setup-only is worked out on each request (ADR 0094), so the request
  after the first factor is added is a normal one, in the same session.
- **The last one stays.** The point ADR 0094 marked _proposed_ is confirmed: someone who must have
  a passkey or the authenticator cannot remove the last of them, `IDENTITY_STRONG_FACTOR_LAST`
  (409).
- **Onboarding starts with `security`.** It is done when the owner has either factor. Creating a
  business without it is refused, also with `IDENTITY_STRONG_FACTOR_REQUIRED`, so that a client
  shows one screen for both.

## Consequences

- The waiver is for setup-only sessions, as decided. A person opening their first business owns
  nothing yet, so they are not setup-only: their first factor takes a step-up (their password and
  a code). Widening the waiver to anyone's first factor would spare them that code, and would also
  let a session stolen within ten minutes of signing in add a passkey to an account that has
  none. Henson chose to keep it as it is.
- A request that added the first factor and whose answer was lost, sent again, is asked for a
  step-up: the session is no longer setup-only. The client lists the passkeys, or reads the
  authenticator's status, to see that it worked.
- Two requests sent at the same moment could both be waived, and add two first factors. Both come
  from the session that has just signed in.
- The gateway and core are deployed together for this change: core refuses person tokens from a
  gateway that does not send the claim.
- Creating a business has no route yet. When it gets one, it calls onboarding's `startBusiness`,
  which holds the check, and not tenancy's `createBusiness`.
- Marking a role over HTTP comes with the routes for roles, in their own PR.
