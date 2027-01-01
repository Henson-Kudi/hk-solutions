# @hk/client/auth

A person's session in the client apps, and the port the sign-in screens call (ADR 0132).

```tsx
// The app makes one store, with the real port (row 4.2) or the fake.
const store = new SessionStore({
  port: new FakeAuth({ accounts: [...] }),
  sync: browserSessionSync(),
});

root.render(
  <AuthProvider store={store}>
    <App />
  </AuthProvider>,
);

function App() {
  const session = useSession();
  if (session.status === 'starting') return <Loading />;
  if (session.status === 'signed_out') return <SignIn />;
  return <Home />;
}
```

- **`AuthPort`** is what the clients ask of core to sign up and in. Its answers carry no refresh
  token: on the web the gateway keeps it in an httpOnly cookie (ADR 0131), and a desktop or mobile
  adapter keeps it in the system's key store. It rejects with `AuthProblem` (core's problem body,
  which `problemOf` in `@hk/client/forms` reads) or `AuthUnreachable` (no answer).
- **`SessionStore`** holds the access token in memory, refreshes it a minute before it expires, and
  finds the session on a page load. `signInWithPassword`, `signInWithCode`, `signInWithPasskey`
  and `finishSignIn` start a session; each answers where the sign-in got to, with the second step
  when there is one. `signOut` answers `{ ended: false }` when core could not be told.
- **For the data client** (row 4.2): `accessToken()` before a call, and `renew(rejected)` after a
  401, which answers a newer token or `null` when the session is over.
  `setSetupRequired(true)` after `IDENTITY_STRONG_FACTOR_REQUIRED`.
- **`browserSessionSync()`** shares the session between the tabs of a browser: one refresh at a
  time, under a Web Lock, and each new token, sign-out and ended session sent to every tab. Without
  it, as on desktop and mobile, the store is alone.
- **`FakeAuth`** is core and the gateway in memory, for tests and stories: the same codes and
  statuses, a refresh that kills the token before it, and `failNext`, `endEverySession`, `isLive`
  and `calls` to drive and inspect it. Every code it sends is `FAKE_CODE`.

Run the tests with `nx test client-auth`.
