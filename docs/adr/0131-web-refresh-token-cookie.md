# ADR 0131: The web client's refresh token, in a cookie the gateway sets

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: the web app keeps its refresh token in an httpOnly cookie set
  by the gateway, over local storage and over keeping it in memory only.
- **Decides:** what ADR 0079 left to the first web app: cookies or bearer tokens, CSRF, CORS.
- **Partly supersedes:** ADR 0070, "the body as it came", for the routes below only.
- **Relates to:** ADR 0017 (sessions), ADR 0080 (signing in over HTTP), ADR 0088 (the second
  step), ADR 0129 and 0130 (the client libs), row 4.1 (`client/auth`).

## Context

A sign-in answers with an access token (minutes) and a refresh token (days), both in the body. The
desktop and mobile apps keep the refresh token in the system's own key store. A web page has no
such store: whatever a script can read, an injected or compromised script can read too, and a
stolen refresh token keeps a session alive for its whole life. Only a cookie marked `HttpOnly` is
out of every script's reach, and only a server can set one.

## Decision

1. **The web client asks for the cookie with a header, `X-HK-Refresh: cookie`,** on each sign-in,
   refresh and sign-out. Without it, nothing changes: desktop and mobile get the token in the body.
2. **On a sign-in answer** (password, code, passkey, second step) **and a refresh answer** that
   succeeded, the gateway takes `refreshToken` out of the body and sets it as
   `hk_refresh=<token>; Max-Age=<until refreshExpiresAt>; Path=/v1/auth; HttpOnly; Secure;
SameSite=Strict`. A refusal, or a second step still to take, goes back as it came.
3. **On `POST /v1/auth/refresh` with the header,** the gateway sends core
   `{ "refreshToken": <the cookie's> }` in place of the client's body, which it reads and drops. No
   cookie: the gateway answers 401 `GATEWAY_REFRESH_COOKIE_MISSING` and core is not asked. Core
   refusing the token (401) clears the cookie.
4. **Sign-out clears it** after core's 2xx. Routes that end every session (a recovery, a cancelled
   identifier change) leave it: the next refresh is refused and clears it then.
5. **Only those answers are read.** They go through a second proxy that buffers the answer, up to
   64 KiB, past which it is a 502; a compressed answer is a 502 too. Every other request and answer
   streams through untouched, as ADR 0070 has it, and the `Cookie` header still reaches no service.
6. **CSRF.** The access token is a bearer token the web app holds in memory, not an ambient
   credential, so the routes it calls need no CSRF defence. The cookie is sent only to
   `/v1/auth`, never across sites (`SameSite=Strict`), and the gateway acts on it only with the
   custom header, which a cross-site page cannot add without a CORS preflight that is refused.
7. **CORS: none.** The web app is served from the same origin as `/v1`: a reverse proxy or CDN in
   front of both in production, the Vite dev server's proxy locally. The gateway sends no CORS
   headers. A web app on another origin would need a new ADR with an allow-list.
8. **The contracts say it:** `REFRESH_COOKIE_HEADER`, `REFRESH_COOKIE`, `REFRESH_COOKIE_PATH`, the
   routes it applies to, and `cookieSessionTokens` and `cookieSignInResult`, the answers a web
   client gets.

## Consequences

- The gateway reads the body of five of core's answers, and writes the body of one request. Every
  other route keeps the raw body, so provider webhooks are unaffected.
- `Secure` cookies need HTTPS, except on `localhost` and `127.0.0.1`, which browsers treat as
  secure: local development works over plain HTTP there.
- The web app keeps the access token in memory and refreshes on load and before expiry; a reload
  costs one refresh. `client/auth` builds on this.
- Rejected: local storage (readable by any script on the page); memory only (a sign-in at every
  reload and in every tab, bad for a till); the gateway holding sessions itself (state the gateway
  does not keep, ADR 0069).
