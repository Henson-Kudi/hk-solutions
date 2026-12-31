# ADR 0070: Letting a request through the gateway

- **Status:** Accepted; partly superseded by ADR 0079 (three kinds of request) and ADR 0131 (the
  web refresh token cookie)
- **Date:** 2026-12-04
- **Decided by:** Henson
- **Relates to:** ADR 0007 (internal tokens), ADR 0017 (sessions), ADR 0067 and 0068 (what the
  gateway asks core), ADR 0069 (the gateway and its routes), plan section 13.1, plan row 3.11

## Context

ADR 0069 gave the gateway its frame and the table of which URL belongs to which service. This
ADR fixes what it does with a request: who is asking, may it go through, and how it is sent on.
Plan section 13.1 gives the steps. Rate limits, the step before these, come in the PR after
this one.

## Decision

### The order of the questions

For every request under `/v1`:

| #   | Question                                                   | If not                             |
| --- | ---------------------------------------------------------- | ---------------------------------- |
| 1   | Does a service own the address?                            | 404                                |
| 2   | Does it carry a session token? (`Authorization: Bearer …`) | 401                                |
| 3   | Does it say which business it is in? (`X-Business-Id`)     | 400                                |
| 4   | Does core let it through? (ADR 0067, 0068)                 | core's own answer: 401 403 404 402 |
| 5   | Is that service deployed here?                             | 503                                |
| 6   | A token is minted and the request is sent on               | 502, 504                           |

`X-Branch-Id` is optional, as in the plan. The headers are not believed: they are what core is
asked about.

**Why 5 comes after 4:** a business that does not have a product hears so (402) whether or not
that product's service is running here.

### Core is asked for every request, and nothing is kept

The contract would let the gateway keep an answer until the session's access token runs out. It
does not. A person who signs out, loses a role or is removed from a business is refused at their
next request, not some minutes later.

**The cost** is one call to core for each request. It is to be measured before anything is
kept, and what could be kept without harm is then a decision of its own.

### Which of core's refusals reach the client

Only those the contract lists (`ADMISSION_REFUSALS` in `contracts/core-api`): the code of each,
and its status. They are passed on as core gave them.

**Any other answer of core is a 503** (`GATEWAY_CORE_UNAVAILABLE`) that says nothing of why, and
is logged as an error.

**Why:** core also answers 401 when it does not believe the gateway's own token: a wrong key in a
deployment. Passed on, that would tell every person that their session is over and sign them all
out. A test in core holds the list to exactly what core answers, so a refusal core adds cannot be
forgotten.

### What the service is given

- **A token of the gateway's own** in place of the client's (ADR 0007): who the person is, the
  tenant, the business, the branch if the request names one, and what they may do, **as core
  answered**. It is for that one service and good for 60 seconds. It is signed with the gateway's
  key, `INTERNAL_AUTH_SIGNING_KEY`; the services hold the public half.
- **The path without the version**, with its query as written.
- **The body as it came.** The gateway reads no body: no parser runs in it. So a provider's
  webhook will keep its raw body, as the plan asks.
- **The id of the request**, the same one core and the client get.
- **The rest of the client's headers**, but for these:

| Not passed on                             | Why                                                      |
| ----------------------------------------- | -------------------------------------------------------- |
| the session token                         | It is the gateway's and core's business. Replaced.       |
| `X-Business-Id`, `X-Branch-Id`            | The token says where the request is, after core checked. |
| `Cookie`                                  | Nothing behind the gateway uses any.                     |
| `Forwarded`, `X-Forwarded-*`, `X-Real-Ip` | A client can write anything there. See below.            |

**Which address a request came from is not passed on yet.** The gateway sits behind a load
balancer, and it must know which proxy in front of it to believe before it can say. That is
settled with rate limits, which need the same answer.

### When the service does not answer

| What happened                                      | Answer                | Code                           |
| -------------------------------------------------- | --------------------- | ------------------------------ |
| No service is deployed here for the address        | 503                   | `GATEWAY_SERVICE_NOT_DEPLOYED` |
| It cannot be reached, or drops the connection      | 502                   | `GATEWAY_UPSTREAM_UNREACHABLE` |
| It stays silent for longer than `UPSTREAM_TIMEOUT` | 504                   | `GATEWAY_UPSTREAM_TIMEOUT`     |
| It breaks off after its answer has begun           | the connection is cut | -                              |

- **The gateway never sends a request twice.** After a 502 or a 504 a write may or may not have
  happened. The client repeats it with the same idempotency key, and the service answers what it
  answered (ADR 0005).
- **What a service answers is passed back as it is**, whatever the status.
- The timeout is a silence, not a length: a long download that keeps coming is not cut.

### How it is sent on

With `http-proxy-middleware` (which uses `httpxy`): an established library for what is easy to
get subtly wrong, such as the headers that belong to one connection only.

The headers are changed on the request itself before the library is handed it. Its own hook for
changing them is skipped for a request that carries `Expect`, and the client's session token
would then have gone to the service.

## Consequences

- **Every address under `/v1` needs a session and a business.** Three kinds of route do not fit,
  and none exists yet: sign-in, sign-up and provider webhooks (no session), and "my account" or
  "my businesses" (a session, no business). They come with core's first public routes. The
  contract will then say what each of core's prefixes needs, and the gateway will ask core the
  other question it already has (`/internal/sessions/authenticate`).
- **Nothing limits how often anyone may ask.** Rate limits are the next PR.
- **No CORS.** A web app served from another origin cannot call the gateway from a browser yet.
  The plan does not say where the web apps are served from; it is to be decided with the first of
  them.
- **No WebSockets.** Nothing in the plan needs them yet.
- **No trace is continued yet.** No server starts tracing so far. A `traceparent` a client sends
  goes to the service as sent.
- **The gateway sets no limit of its own on the size of a body.** Each service has its own.
- A service that answers 401 to the gateway's token, because it holds the wrong key, is passed
  back as a 401. That is a fault of a deployment, and shows in the service's own log.
- The gateway's own error codes are `GATEWAY_BUSINESS_REQUIRED`, `GATEWAY_HEADER_INVALID` (400),
  `GATEWAY_CORE_UNAVAILABLE`, `GATEWAY_SERVICE_NOT_DEPLOYED` (503), `GATEWAY_UPSTREAM_UNREACHABLE`
  (502) and `GATEWAY_UPSTREAM_TIMEOUT` (504). Their texts for people are owed with the first app.

## Alternatives considered

- **Keep core's answer for a few minutes.** Rejected for now: a removed member would keep working
  for that long. To be looked at again with measurements.
- **Pass on any 4xx of core.** Rejected: see above, a wrong key would sign everybody out.
- **Check the session in the gateway itself, from a signed access token.** Rejected by ADR 0017:
  a session is looked up, so that signing out works at once.
- **Send a failed request again.** Rejected: the gateway cannot know whether a write happened.
- **Pass the client's `X-Forwarded-For` on as it is.** Rejected: a service would then believe
  whatever a client wrote.
- **Write the forwarding by hand on `node:http`.** Rejected: more code of our own on the one
  path every request takes.
