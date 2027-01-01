# ADR 0136: How the clients talk to the services

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: row 4.2 in three PRs, the data client first, with the HTTP
  adapter of `client/auth`; React Router 7 for the web shell, in the next PR.
- **Decides:** the HTTP layer of `@hk/client/data-client`, its ports, and the web's `AuthPort`.
- **Relates to:** ADR 0005 (idempotency), ADR 0079 (three kinds of request), ADR 0086 (step-up),
  ADR 0130 (forms read problems), ADR 0131 (the refresh cookie), ADR 0132 (the client's session),
  ADR 0135 (a person's access), plan sections 3 and 6.4.

## Context

The screens of `client/auth` run on a port with a fake behind it (ADR 0132). The web shell needs
the real thing: calls to the gateway for the auth routes, and for core's routes as the signed-in
person in a business. Every write needs an `Idempotency-Key`; a request in a business names it in a
header; an access token lives 15 minutes and may have been replaced by another tab.

## Decision

- **One transport** sends JSON to the gateway under `/v1` with a 30-second limit. A refusal throws
  `ApiProblem` with the problem body; no answer throws `ApiUnreachable`; an answer its contract
  schema refuses throws `ApiAnswerInvalid`, naming the fields only. Every answer is checked against
  the schema of `@hk/contracts`, so a client and a server of different versions fail loudly and
  early. Nothing is logged: requests and answers hold what people typed.
- **The API client** adds the person's access token, a new `Idempotency-Key` on every write (or the
  caller's), the business and branch headers, and a step-up token when given one. After a 401 it
  asks the session store for a newer token and sends the request once more with the same key;
  never twice. With no session it sends nothing.
- **The headers' names are in `@hk/contracts/core-api`** (`client-headers.ts`), where the gateway
  now reads them too. `API_PREFIX` and `IDEMPOTENCY_KEY_HEADER` repeat the platform's, which a
  client cannot import; a gateway test keeps them equal.
- **The problem body's shape** moves from the forms lib to the data client, which throws it; the
  forms lib re-exports it. `client/auth`'s `AuthProblem` and `AuthUnreachable` become the data
  client's `ApiProblem` and `ApiUnreachable` under their old names, so the session store and the
  screens see one kind of error whichever port answers.
- **Ports, one per product** (plan section 3). `CorePort` starts with what the shell needs:
  `myBusinesses`, `access`, `entitlements`, `branches`, answered by `httpCore` and, in memory, by
  `FakeCore`. It grows with the screens that use it.
- **`httpAuthPort`** is the web's `AuthPort`: every call asks for the cookie (`x-hk-refresh`), none
  sends an access token or a key (the auth routes are public and exempt, ADR 0079), except signing
  out, which sends the access token. The page and the gateway are on one site, as the cookie is
  SameSite=Strict.
- **No React here.** Caching (TanStack Query, plan section 6.4) and hooks come with the web shell;
  desktop and mobile will answer the same ports from their own stores.

## Consequences

- A write that got no answer can be sent again safely with its key; a screen that retries keeps it.
- A new product adds its port and its HTTP adapter here, typed from its contracts.
