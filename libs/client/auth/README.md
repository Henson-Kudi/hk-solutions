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

## Signing in

```tsx
<SignInScreen
  defaultCountry={pack.country} // from the app's country packs
  preferredCountries={servedCountries}
  passkeyDevice={browserPasskeyDevice()}
  onForgotPassword={(typed) => navigate('/reset', { typed })}
  onCreateAccount={() => navigate('/sign-up')}
/>
```

- **`SignInScreen`** signs in with a passkey, or a phone number or email with a password or a code,
  then the authenticator's code (or a backup code) for a person who has one. Phone or email is
  remembered on this device; the number or address is not. It shows how long password sign-in is
  paused after too many wrong passwords, the tries left after a wrong code, the wait before a new
  one, and hides the passkey button where passkeys are off (404 `IDENTITY_PASSKEYS_OFF`). The app
  routes on `useSession()`; `onSignedIn` is there if it needs to know.
- **`PasskeyDevice`** is the device's side of a passkey: `browserPasskeyDevice()` wraps
  `navigator.credentials.get` and turns core's JSON options into bytes and the answer back into
  JSON. `fakePasskeyDevice(id)` signs as a passkey `FakeAuth` knows; with no id it acts as a
  person who closed the prompt.
- **`AUTH_MESSAGES`** are the screens' words in en and fr, and core's refusals as `problem.<code>`.
  Put them in the app's catalogs with the design system's and the forms'.
- The stories ("Screens/Sign in", "Screens/Sign up", "Screens/Reset password") run on
  `FakeAuth`; their files list the made-up accounts.

## Signing up and resetting a password

```tsx
<SignUpScreen
  defaultCountry={pack.country}
  termsHref="/terms"
  privacyHref="/privacy"
  onSignIn={() => navigate('/sign-in')}
/>

<ResetPasswordScreen
  identifier={typed} // what was typed at sign-in, if anything
  defaultCountry={pack.country}
  onBack={() => navigate('/sign-in')}
  onReset={() => navigate('/sign-in?reset=done')}
/>

// and there, in the words of AUTH_MESSAGES:
<SignInScreen notice={reset ? intl.formatMessage({ id: 'auth.reset.done' }) : undefined} … />
```

- **`SignUpScreen`** takes a name and a phone number or email, then the code sent to it. The last
  code verified signs the person in (ADR 0133), through `SessionStore.verifySignUp`, so the app
  goes on to the strong-factor screens on `useSession()`. A number an account already has is
  refused in core's words, beside "Sign in".
- **`ResetPasswordScreen`** asks for a code, then takes the code and a new password together. The
  password's rules tick as it is typed, from the rule core enforces (ADR 0134); a person with an
  authenticator is asked for its code once core says so (ADR 0088). A reset ends every session,
  so the app goes back to sign in: `SignInScreen`'s `notice` can say the password changed.
- The pieces are shared: **`IdentifierField`** (the Phone/Email switch and its field),
  **`PasswordRules`** with the **`newPassword()`** schema, and **`ResendLink`** (a new code, with
  the wait core asks for).

Run the tests with `nx test client-auth`.
