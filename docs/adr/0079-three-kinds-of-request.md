# ADR 0079: Three kinds of request: public, account and business

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** Henson
- **Supersedes:** ADR 0070's "every address under `/v1` needs a session and a business"
- **Relates to:** ADR 0016 and 0017 (sign-up and sign-in), ADR 0021 (invites), ADR 0022 (the PIN),
  ADR 0069 (the gateway's route table), ADR 0070 (session, admission and forwarding), ADR 0071
  (rate limits), plan row 3.11

## Context

ADR 0070 made every address under `/v1` need a session and a business, and named the requests
that do not fit:

- **No session at all:** signing up, verifying a code, signing in, refreshing a session, resetting
  a password, looking at an invite.
- **A session but no business:** "my account" and "my businesses", signing out, listing one's
  sessions, changing one's password, accepting an invite.

The gateway's token for a person (`token_use: user`) names a tenant and a business; a service
refuses one without them. It does not carry the session, which signing out and changing a
password need, nor the time the session was signed in, which setting a PIN needs (ADR 0022).

## Decision

Henson decided on 2026-12-10.

**1. Every prefix of core's public routes says which kind it is.** `contracts/core-api` lists
them with their kind:

- `public`: no session.
- `account`: a session, no business.
- `business`: a session and a business, as every route of a product is.

**2. The gateway admits each kind its own way, and signs what it forwards.**

| Kind       | The client sends                         | The gateway                                                                         | Core receives                                                        |
| ---------- | ---------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `public`   | nothing (any `Authorization` is dropped) | counts the address against a stricter limit                                         | a **service token** of the gateway's, with a scope for public routes |
| `account`  | `Authorization: Bearer` with its session | asks core who the session is (`/internal/sessions/authenticate`); counts the person | a **person token**                                                   |
| `business` | as today, plus `X-Business-Id`           | as ADR 0070                                                                         | a user token                                                         |

- Nothing reaches core unsigned. Core's routes stay closed by default: only health and metrics
  are `@Public()` (ADR 0069).
- `X-Business-Id` and `X-Branch-Id` are dropped for `public` and `account` routes, as every
  header the gateway does not forward is.

**3. A person token (`token_use: person`) is a person signed in, in no business.**

- **Its claims:** the user (`sub`), the session's id (`sid`) and the instant the session was
  signed in (`sat`, ISO 8601). It carries no tenant, business, branch or permissions.
- **It is refused if it carries any of those.** A token is a person token or a user token, never
  both.
- **Only the services allowed to mint user tokens may mint one:** the gateway.
- **The middleware starts no tenant context for it.** Row-level security then shows it no
  business's rows.
- **A person token reaches only a route marked `@RequirePerson()`, and such a route takes only a
  person token.** A route that asks nothing more of its caller still refuses a person token, so a
  business route that forgot its permission check is not opened to someone in no business.

**4. Identity's routes are exempt from idempotency, each with its reason.** The mode that stores
answers would keep session tokens in `idempotency_keys` for a day. The use cases are safe to
repeat already:

- a second sign-in is another session;
- codes have their own limits;
- a repeated sign-up is told the account exists.

**5. The `public` identity routes have a stricter limit: 20 requests a minute per client
address,** beside the 600 of ADR 0071. It is configurable. Core's own limits per account stay:
codes (ADR 0016) and the password lockout (ADR 0017). ADR 0071 owed this.

**6. Sending codes, locally.** Mailpit, a local mail catcher, and an SMTP adapter for email, so
that the local stack and the end-to-end test can sign up by email. SMS, WhatsApp and email
providers, with their staging sandboxes, are a decision of their own before staging (ADR 0076).

**7. In this order, one PR each:**

1. the person token and `@RequirePerson()` (`platform/internal-auth`), with this ADR;
2. the kinds in the contract, and the gateway admitting each;
3. the account audit wired into core, which ADR 0023 and ADR 0064 owe before any deployment;
4. the public identity routes, with the stricter limit;
5. the account routes;
6. Mailpit and the SMTP adapter.

Passkeys, invites and the PIN follow, each with its own decisions. Passkeys need a one-way choice
of domain (ADR 0018).

## Consequences

- **A service can tell from the token alone what kind of caller it has.** The guard enforces each
  kind's routes both ways.
- **Account routes cost the gateway one more call to core per request,** to authenticate the
  session, as business routes already do through admission.
- **Not decided:**
  - whether web clients use cookies or bearer tokens;
  - CORS;
  - CSRF.

  Every client sends a bearer token until the first web app, which decides them (row 4.x).

- **Provider webhooks** have no session, but are not `public` in this sense: they authenticate by
  their provider's signature (ADR 0076), and come with their providers.
