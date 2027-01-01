# ADR 0138: How a client's session ends: refusals that will not change, and a sign-out the page may not wait for

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: both follow-ups of row 4.2 in one PR before row 4.3.
- **Decides:** which refused refreshes end a session, and how the sign-out request reaches core
  when the page goes at once.
- **Supersedes:** in ADR 0132, the rule "a refresh refused with 401 or 403 ends the session". The
  rest of ADR 0132 stands.
- **Relates to:** ADR 0131 (the refresh cookie), ADR 0132 (the client's session), ADR 0136 (the
  data client), ADR 0137 (the web app's shell).

## Context

Two things came up while building and testing the web app (row 4.2).

**A refusal that never changes was retried without end.** ADR 0132 ends the session on a 401 or
403 and counts everything else as a moment's trouble. Against a gateway older than ADR 0131, a
refresh is refused with 400 `REQUEST_INVALID`, every time. The store kept trying every minute, and
the app stayed on "Trying to reach HK Solutions again…" for as long as it was open, with no way to
sign in. Any other 4xx, such as a 404 from a route not deployed, would do the same.

**A sign-out could be lost.** The store ends the session in every tab at once, then tells core
(ADR 0132), so the app shows sign-in before core has answered. The browser test of row 4.2 opened
a new page at that moment. Leaving a page cancels its requests, so core never heard the sign-out:
the refresh cookie still held a live session, and the next page signed straight back in. A person
who signs out and closes the tab within a fraction of a second would leave their session alive the
same way.

## Decision

**A refused refresh ends the session when asking again would not change the answer:** a 401 or
403, as before, and now any other 4xx except 408 and 429. A 408, a 429, a 5xx or no answer at all
is still a moment's trouble, tried again after 2, 5, 15, 30, then every 60 seconds (ADR 0132).

- A person who was signed in is signed out with the reason `ended`. On a page load with no one
  signed in, the reason is `no_session`, and the sign-in screen shows.
- Core's refresh itself refuses only with 401 (`IDENTITY_SESSION_INVALID`). The wider rule is for
  the gateway and what lies between: a request the gateway cannot read, a route that is not there.
- `endsSession` keeps its meaning (401 or 403): it is exported and says whether core ended the
  session. The wider rule is `refreshRefused`, used only by the store's refresh.

**The sign-out request is sent with `keepalive`,** so the browser finishes it even if the page is
closed or left meanwhile. The transport gains a `keepalive` option for this, meant for small
requests only, as browsers cap a keepalive body at 64 KiB. The sign-out has no body.

## Consequences

- An app against an out-of-date gateway, or one missing a route, shows sign-in instead of waiting
  forever. If signing in is refused too, the sign-in screen shows that refusal, as for any other.
- A gateway that answered a passing fault with a 4xx other than 408 or 429 would sign people out.
  The gateway's own faults are 5xx and its rate limit is 429, so none do today; a new gateway
  answer for a passing fault must keep to those.
- Closing the tab right after signing out ends the session at core. When core cannot be reached,
  the store still signs out here and says so, as ADR 0132 has it.
- The browser test of row 4.2 still waits for the sign-out's answer before leaving the page. That
  keeps it checking core's answer, not only that the request was sent.
