# ADR 0071: Rate limits, and the address a request came from

- **Status:** Accepted
- **Date:** 2026-12-05
- **Decided by:** Henson
- **Relates to:** ADR 0069 (the gateway and its routes), ADR 0070 (letting a request through),
  plan section 13.1, plan row 3.11

## Context

Plan section 13.1 has the gateway limit how often anyone may ask, per address and per person.
ADR 0070 left open which address a request came from: the gateway sits behind a load balancer,
and has to know what in front of it to believe. Both need the same answer, so they are settled
together.

Henson decided on 2026-12-04 that when Redis is down the limits are counted in memory, and
requests keep going through.

## Decision

### Two limits, each for a minute

| Limit       | Counted for                | When                            | Default      | Setting                         |
| ----------- | -------------------------- | ------------------------------- | ------------ | ------------------------------- |
| per address | every request under `/v1`  | first, before anything else     | 600 a minute | `RATE_LIMIT_ADDRESS_PER_MINUTE` |
| per person  | every request core lets in | after core has said whose it is | 300 a minute | `RATE_LIMIT_PERSON_PER_MINUTE`  |

Over a limit the answer is **429**, code `RATE_LIMITED`, with `Retry-After` in seconds.

- **The address limit is the higher one, on purpose.** A shop's tills share one address, and a
  mobile network puts thousands of people behind a few. It is there to stop a flood, not to
  ration people. The person limit is what holds one account back.
- **A request to an address nobody owns, or without a token, is counted too.** Those are what a
  flood is made of.
- **Health and metrics are not counted.** They are not under `/v1`.
- **An IPv6 address is counted by its first 64 bits.** One subscriber is handed that whole range,
  and could otherwise use a new address for every request.

The numbers are proposals. They are settings, to be changed from what the first real traffic
shows.

### Counted in Redis; in memory when Redis is away

The counts are in Redis so that every gateway shares them. When Redis is not connected, or takes
longer than 250 ms to count, the gateway counts in its own memory:

- requests keep going through, and each gateway alone still enforces the limits;
- with several gateways the effective limit is then several times the setting;
- it is logged once when it starts and once when it ends, not for every request;
- **the gateway's readiness does not depend on Redis.**

### The address a request came from

`TRUSTED_PROXY_HOPS` says how many proxies of ours stand in front of the gateway. **It has no
default.**

- Each proxy adds the address it was called from to the end of `X-Forwarded-For`. A client can
  write anything at the start of it. So the gateway believes only the entries our own proxies
  added: the address is the one that many places from the end.
- `0`: the header is not read; the address is the one that connected.
- A request with fewer entries than proxies did not come through them. It is counted by the
  address it connected from.

**Why no default:** set too low, everybody is counted as the load balancer's one address, and a
busy hour answers 429 to all. Set too high, anybody can write the address they are counted under.
Neither is safe to assume.

### What a service is told

The gateway sets `X-Forwarded-For` to that one address, in place of whatever the client wrote
(ADR 0070 left this open). A service may record it, in an audit trail for one. It is never proof
of who someone is.

## Consequences

- **Sign-in and sign-up have no stricter limit yet.** They are to have one, and their routes do
  not exist yet. It comes with them (ADR 0070: routes that need no session).
- The gateway now needs `REDIS_URL`. It starts and serves without Redis being reachable.
- An address is never written to the log by the limiter: only which limit was reached.
- A count that fails in Redis and in memory lets the request through, and is logged as an error:
  a fault of the counter must not close the door on everybody.
- The limits are per minute, with no allowance for a burst beyond them. An app that syncs after a
  day offline sends many requests at once; whether 300 a minute is enough for it is to be seen
  with phase 6.

## Alternatives considered

- **Refuse everything when Redis is down.** Rejected by Henson: Redis is not worth an outage.
- **No limit when Redis is down.** Rejected: the moment Redis is down is a bad one to be open.
- **Believe the first entry of `X-Forwarded-For`.** Rejected: it is whatever the client wrote.
- **A list of trusted proxy addresses instead of a count.** Rejected for now: a managed load
  balancer's addresses change. A count is what the deployment knows.
- **Count per address only until the session is known.** Rejected: both are counted, since a
  flood from one address is not made better by a valid token.
- **`express-rate-limit`.** Rejected: `rate-limiter-flexible` has the fallback to memory built in,
  and counts by any key, not only by request.
