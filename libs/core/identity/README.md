# core/identity

Who a person is, and how they prove it. Decisions and their reasons: `docs/adr/0016` (accounts),
`docs/adr/0017` (sessions), `docs/adr/0018` (passkeys), `docs/adr/0020` (access),
`docs/adr/0021` (invites), `docs/adr/0022` (the approval PIN) and `docs/adr/0023` (the trail of
an account).

Identity was delivered in five parts (plan row 3.2): **accounts**, **sessions**, **passkeys**,
**access** (roles, memberships, choosing a business, invites) and the **approval PIN** for
shared devices.

| Lib              | Runs on              | What it holds                                                           |
| ---------------- | -------------------- | ----------------------------------------------------------------------- |
| `domain`         | API, desktop, mobile | Identifiers, the password policy, one-time code rules, the user         |
| `application`    | API, desktop, mobile | Ports, the account use cases, in-memory adapters, conformance suites    |
| `infra-pg`       | API only             | Tables, PostgreSQL repositories, Argon2id and HMAC from Node's `crypto` |
| `infra-webauthn` | API only             | The real passkey verifier, on `@simplewebauthn/server`                  |

## Using it

```ts
const accounts = createAccounts({
  users: new PgUserRepository(tables),
  otps: new PgOtpRepository(tables),
  sessions: new PgSessionRepository(tables),
  passwordAttempts: new PgPasswordAttemptsRepository(tables),
  unitOfWork: createPgIdentityUnitOfWork(database),
  passwordHasher: createArgon2idPasswordHasher(),
  otpCodec: createHmacOtpCodec(secretFromConfiguration),
  messenger,
  clock,
  newId,
  appName,
});

const { userId, codeSent } = await accounts.signUp({ name, phone, email, password });
await accounts.verifyCode({ identifier: phone, code });
```

Account use cases: `signUp`, `verifyCode`, `resendCode`, `requestPasswordReset`, `resetPassword`,
`changePassword`. `changePassword` asks for no proof of its own: call it only behind the step-up
`core.password.change` (ADR 0088), as `PUT /me/password` does.

Tier 2 recovery (ADR 0087, ADR 0090): `createRecovery` with `PgRecoveryRepository`, a
`BusinessOwnership` from tenancy, and `RecoveryNotices` and `SecurityAlerts`. Use cases:
`requestRecoveryCode`, `startRecovery`, `completeRecovery`, `cancelRecoveryByLink`,
`cancelRecovery`, `cancelRecoveryOnSignIn` and `openRecovery`. The notices and alerts must not
throw: they run after the transaction has committed.

Adding or changing a phone number or email (ADR 0087, ADR 0092): `createIdentifierChanges` with
`PgIdentifierChangeRepository`, `IdentifierChangeNotices` and `SecurityAlerts`. Use cases:
`requestIdentifierCode`, `changeIdentifier` and `cancelIdentifierChangeByLink`.
`changeIdentifier` asks only for the code to the new one: call it behind a step-up. For seven
days the old one is held for its person, the new one cannot start a recovery, and no other
change of its kind can be made, so `createAccounts` and `createRecovery` take the same
repository as `identifierChanges`. `createMessengerIdentifierChangeNotices` sends the notices
through core's messenger, with the cancel link built around its token (ADR 0093); core runs
`changeIdentifier` as the step-up action `core.identifier.change`.

A passkey or the authenticator, required (ADR 0094, ADR 0095): `createStrongFactors` says whether
a person must have one and whether they do. `createSessions`, `createPasskeys` and
`createAuthenticators` take it as `strongFactors`, and `createAccess` as `memberSessions`, for the
sign-outs a change of role brings. While `authenticate` answers `setupOnly: true`, the caller must
refuse everything but setting one up and signing out.

Pass `audit: createAccountAudit(accountLog)` to `createAccounts`, `createSessions` and
`createPasskeys` to record sign-ins, sign-outs, password changes and passkeys in the account's
own audit trail. `accountLog` is an audit log over `PgAccountAuditStore`, not the business one.
Without it nothing is recorded.

`createSessions` takes the same options plus `tokenCodec: createNodeTokenCodec()`. Session use
cases: `signInWithPassword`, `requestSignInCode`, `signInWithCode`, `refresh`, `authenticate`,
`signOut`, `signOutEverywhere`, `listSessions`.

```ts
const tokens = await sessions.signInWithPassword({ identifier: phone, password });
const who = await sessions.authenticate({ accessToken: tokens.accessToken });
const next = await sessions.refresh({ refreshToken: tokens.refreshToken });
```

`createPasskeys` takes `passkeys`, `passkeyChallenges` and a `verifier`:

```ts
const verifier = createWebAuthnVerifier({
  rpId: 'hk.example', // cannot be changed later: see ADR 0018
  rpName: appName,
  origins: ['https://app.hk.example'],
});

const start = await passkeys.beginSignIn();
// The client passes start.options to the device and sends back its response.
const tokens = await passkeys.finishSignIn({ challengeId: start.challengeId, response });
```

Passkey use cases: `beginRegistration`, `finishRegistration`, `beginSignIn`, `finishSignIn`,
`listPasskeys`, `renamePasskey`, `removePasskey`.

`createAccess` answers what a person may do in a business, and manages its roles and members:

```ts
const access = createAccess({
  users,
  roles: new PgRoleRepository(tables),
  memberships: new PgMembershipRepository(tables),
  directory: new PgMembershipDirectory(tables),
  unitOfWork: createPgAccessUnitOfWork(database),
  entitlements,
  audit: createAccessAudit(auditLog),
  clock,
  newId,
});

// For each request, from its business and branch headers:
const who = await access.authorize({ userId, businessId, branchId });
// who.permissions, who.branchIds, who.isOwner
```

Access use cases: `provisionBusiness`, `authorize`, `listBusinesses`, `listRoles`, `createRole`,
`updateRole`, `deleteRole`, `listMembers`, `addMember`, `changeMemberRole`, `setMemberBranches`,
`suspendMember`, `reinstateMember`, `removeMember`.

`createInvites` takes the same storage plus `invites`, `inviteTokens`, a `tokenCodec`, the
`messenger`, and two things from outside identity: the business's name and the address of the
invite page.

```ts
const invites = createInvites({
  ...accessOptions,
  invites: new PgInviteRepository(tables),
  inviteTokens: new PgInviteTokenDirectory(tables),
  tokenCodec: createNodeTokenCodec(),
  messenger,
  businesses, // { nameOf(scope) }, answered by tenancy
  appName,
  inviteLink: (token) => `https://app.hk.example/invite/${token}`,
});

await invites.inviteMember({ scope, actorUserId, identifier: phone, roleId });
// The person opens the link, signs in with that phone number, then:
const preview = await invites.previewInvite({ token }); // needs no account
const membership = await invites.acceptInvite({ token, userId });
```

Invite use cases: `inviteMember`, `resendInvite`, `cancelInvite`, `listInvites`, `previewInvite`,
`acceptInvite`.

`createStepUp` is the approval PIN. A member sets their own; on a cashier's till, someone with
more access types theirs to approve one thing:

```ts
const stepUp = createStepUp({
  ...accessOptions,
  pins: new PgPinRepository(tables, newId),
  stepUpAttempts: new PgStepUpAttemptsRepository(tables, newId),
  pinHasher: createArgon2idPasswordHasher(),
});

await stepUp.setPin({ scope, userId, pin, signedInAt }); // signedInAt from authenticate()
const approvers = await stepUp.listApprovers({ scope, requestedBy, permission: 'invoices:void' });
const approval = await stepUp.approve({
  scope,
  requestedBy, // the cashier signed in on the device
  deviceId,
  approverUserId,
  pin,
  permission: 'invoices:void',
  branchId,
});
```

Step-up use cases: `setPin`, `removePin`, `pinStatus`, `listApprovers`, `approve`.

`approve`, `listApprovers` and `pinStatus` run offline. Every other use case here needs the
server.

## Rules worth knowing before changing anything

- **The identity tables are global**, not tenant-scoped: a person can belong to several businesses.
  They are listed in `IDENTITY_GLOBAL_TABLES`. Do not add a table to that list to quiet the tenancy
  check.
- **A wrong code is counted in a transaction that commits**, and the error is raised after it. Do
  not move the `throw` inside the unit of work. The same holds for ending a session on reuse of a
  refresh token, and for counting a password attempt.
- **A password attempt is counted before the password is checked.** Do not reorder them.
- **Tokens are returned once and never stored.** Only their SHA-256 is.
- **A passkey challenge is taken out of storage before the response is checked**, in a transaction
  that commits. Do not check first and remove after.
- **`roles`, `memberships` and `invites` are tenant-scoped; `user_businesses` and `invite_tokens`
  are the only global access tables.** Each only says where to look: `authorize` always reads the
  membership inside the business before answering, and an invite link is honoured only by the
  invite itself, read inside its business. Do not answer from either directory alone.
- **An invite is only as good as the member who sent it.** Accepting checks that the sender
  could still add the person today. Admission goes through `admit` in `access-core.ts`, the same
  code `addMember` uses; do not write a second way of creating a membership.
- **An invite's token goes into the message and nowhere else.** It is not returned to the caller,
  not stored and not written to the audit trail. Neither is the invited phone number or email
  written to the audit trail.
- **Nobody grants, or acts on, access greater than their own**, the owner's membership is never
  changed, and nobody changes their own. These checks are in `access.ts`; a new way of changing a
  role or a member must go through them.
- **A new resource in the permission registry needs a decision for each built-in role**, in
  `libs/contracts/permissions/src/lib/system-roles.ts`. A test fails without one.
- **Only `infra-webauthn` imports the WebAuthn library.** Everything else goes through the
  `PasskeyVerifier` port.
- **An account event is recorded in the transaction that makes the change.** Where a use case
  commits before raising an error (a wrong password, a reused refresh token), the event belongs
  in the part that commits. Never record an attempt for an identifier with no account, and never
  one that was refused because the account is locked: a write-once table must not be fillable
  from outside.
- **A PIN attempt is counted before the PIN is checked**, in a transaction that commits, for the
  device and for the approver. Do not check first, and do not move the count into the unit of
  work that raises the error.
- **A PIN is not a way to sign in**, and only its owner sets it. Do not add a way for one person
  to set another's.
- **The offline use cases must behave the same on every storage.** A new adapter for PINs runs
  `runStepUpParityScenario` and compares with `STEP_UP_PARITY_TRANSCRIPT`.
- **Nothing here may put a phone number, an email, a code, a PIN or a password in an error or a
  log.** Use `maskIdentifier`.
- **Codes, PINs and passwords are never stored.** Codes are stored as a keyed hash, passwords and
  PINs as Argon2id. A PIN's hash is still a secret: six digits can be tried exhaustively.
- A new adapter for a repository must pass its conformance suite: `userRepositoryConformance`,
  `otpRepositoryConformance`, `sessionRepositoryConformance`, `passwordAttemptsConformance`,
  `passkeyRepositoryConformance`, `passkeyChallengeConformance`, `roleRepositoryConformance`,
  `membershipRepositoryConformance`, `membershipDirectoryConformance`,
  `inviteRepositoryConformance`, `inviteTokenDirectoryConformance`, `pinRepositoryConformance`,
  `stepUpAttemptsConformance`.

## Testing

`insecureTestPasswordHasher`, `createTestOtpCodec`, `createTestTokenCodec`,
`createFakePasskeyVerifier` and `FakePasskeyDevice` are stand-ins for tests only. The real
verifier is tested with `VirtualAuthenticator`, a software authenticator that makes real
signatures; it lives in `infra-webauthn` and is not exported.
`createInMemoryIdentityStore` gives repositories with a unit of work that rolls back on failure,
like a database. The `infra-pg` tests need PostgreSQL (`pnpm infra:up`).

`infra-pg/src/lib/identity-flows.spec.ts` walks the whole journey on PostgreSQL, from sign-up to
an approval at a till. Read it first to see how the parts fit together.
