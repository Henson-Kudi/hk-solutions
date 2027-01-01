# ADR 0132: The client's session, shared by the tabs of a browser

- **Status:** Partly superseded by 0138 (which refused refreshes end the session)
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: `client/auth` in three parts, the port, the session and a fake
  first. The sharing between tabs below is proposed in the same PR and accepted with it.
- **Decides:** how a client holds a session: where the access token lives, when it is refreshed,
  and how several tabs of one browser share one session.
- **Relates to:** ADR 0017 (sessions and rotation), ADR 0088 (the second step), ADR 0094 (a
  session that must set up a strong factor), ADR 0130 (forms), ADR 0131 (the refresh cookie),
  row 4.1 (`client/auth`), row 4.2 (`client/data-client`).

## Context

Since ADR 0131 a web client never sees its refresh token: the gateway keeps it in an httpOnly
cookie and the client gets only the access token, which works for 15 minutes. The client has to
refresh before then, and after a page load, when memory is empty, it finds its session by a
refresh with the cookie.

Two facts of core make this harder than it sounds (ADR 0017):

- **A refresh kills the access token before it**, at once, not at its expiry.
- **A refresh token used twice ends the session**, unless the second use is within 30 seconds and
  the pair issued in between was never used. ADR 0017 says it plainly: clients must not run two
  refreshes of one session at the same time.

Every tab of a browser sends the same cookie, so every tab is the same session. If each tab
refreshed on its own, one tab's refresh would kill the access token of every other tab, each would
then refresh in turn and kill the others', and two doing so at once could look like theft. Opening
a new tab would do the same: its first refresh would sign the open tabs' tokens out from under
them.

## Decision

**A port, a store and a fake, in `@hk/client/auth`.**

- `AuthPort` is what the screens and the session ask of core: sign up, the codes, the four ways to
  sign in, the second step, refresh, sign out, the password reset. It is typed from the identity
  contracts, with the web's answers: no refresh token ever reaches the caller. An adapter for
  desktop or mobile keeps the refresh token in the system's key store itself and answers the same
  way, so nothing above the port ever holds one.
- The HTTP adapter arrives with `client/data-client` in row 4.2. Until then the screens run on
  `FakeAuth`, which answers as core and the gateway do: the same codes and statuses, the same
  answer whether or not an identifier has an account, rotation that kills the token before it,
  and the refresh token kept in a "cookie" the caller never sees.
- `SessionStore` holds the session. The access token stays in memory, never in storage, and is not
  part of the state the screens see. The screens see one of three states: starting, signed in
  (with the person, the session, and whether it may only set up a strong factor), or signed out
  (with why: there was none, the person signed out, or core ended it).

**When it refreshes.**

- A minute before the access token expires, and on a page load. After a 401 the data client asks
  with `renew(rejectedToken)`: if the store already holds a newer token it gives that one without a
  refresh.
- Callers who ask at once share one refresh.
- A refresh refused with 401 or 403 ends the session. A 429, a 5xx or no answer at all is a
  moment's trouble: the person stays signed in and the store tries again after 2, 5, 15, 30, then
  every 60 seconds.
- An answer that comes after a sign-in or a sign-out, here or in another tab, is for what was
  before, and is dropped.
- **A device whose clock is wrong.** The store judges expiry by the device's clock against the
  server's expiry time. A clock set fast would make every new token look expired and refresh
  without end. So a token taken in the last 30 seconds counts as live whatever the clock says, and
  no refresh comes sooner than 30 seconds after one. A clock set slow only means the token expires
  before the store expects; the 401 and `renew` cover it.

**The tabs share the session** through a `SessionSync` port:

- A Web Lock lets one tab refresh at a time. A tab that waited for the lock and finds that another
  tab's new token came meanwhile does not refresh again.
- A `BroadcastChannel` carries each new token to the other tabs, and a sign-out or an ended
  session to all of them.
- A new tab first asks the open tabs for their token, and waits 150 milliseconds. Only if none
  answers does it refresh.
- Both are same-origin only. A message that is not one of ours is ignored.
- Where a browser has no Web Locks, refreshes are one at a time within each tab, and core's
  30-second window covers two tabs at once.
- Desktop and mobile have one window: the same store runs with an in-process bus, a formality
  there.

**Signing out** ends the session in every tab at once, then tells core. When core cannot be told,
the store still signs out here but says so: on the web the cookie then still holds the session, and
the next page load would find it. The sign-in screen (part 2) tells the person.

**React.** `AuthProvider` starts the session once, StrictMode's second effect included;
`useSession` reads the state and `useAuth` gives the store, whose `port` the screens use for the
calls that do not touch the session (sign-up, codes, reset).

## Consequences

- A refresh never signs another tab out, and opening a tab costs no refresh.
- An access token is visible to any script in the page, as any in-memory token is; a tab's channel
  to the others adds nothing a script in the page could not already read. The refresh token stays
  out of reach (ADR 0131).
- A refresh does not say whether the session may only set up a strong factor. A session found on a
  page load counts as full until the data client meets `IDENTITY_STRONG_FACTOR_REQUIRED` and tells
  the store (`setSetupRequired`). A `setup_required` sign-in is marked from the start and the mark
  survives its refreshes.
- While one tab holds the lock, the others wait for it. The HTTP adapter (row 4.2) must put a time
  limit on its requests, so that a hung refresh cannot hold every tab.
- The browser itself can still race: a refresh that left before a sign-in in another tab can set
  its cookie after the sign-in's. The store drops that answer, and the next refresh or 401 puts the
  tabs right.

## Alternatives considered

- **Each tab its own session**, each signing in on its own: impossible with one cookie per browser,
  and a person would sign in once per tab.
- **Core keeping the old access token alive until its expiry**: that would weaken ADR 0017, which
  stops a stolen pair at the next rotation, and change core for a client's convenience.
- **Keeping the access token in `localStorage` for the tabs to share**: any script could read it
  at any time, long after the page that took it closed.
- **Only the tab in front refreshes**: a tab in the background then holds a dead token and fails
  its next call; the lock gives the same safety without that.
