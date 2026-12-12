import { randomBytes } from 'node:crypto';
import { createAuditLog, type AuditLog } from '@hk/core/audit/application';
import { accountAuditScope } from '@hk/core/audit/domain';
import {
  PgAccountAuditStore,
  accountAuditEventsTable,
  nodeSha256,
  type AccountAuditEventsTable,
} from '@hk/core/audit/infra-pg';
import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccess,
  createAccountAudit,
  createAccounts,
  createFixedEntitlements,
  createInvites,
  createSessions,
  createStepUp,
  type AccessService,
  type Accounts,
  type BusinessScope,
  type InvitesService,
  type Sessions,
  type StepUpService,
  tokensOf,
  createFixedStrongFactors,
  createRecordingMemberSessions,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import {
  createDatabase,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import {
  FixedClock,
  createUuidV7Generator,
  isDomainError,
} from '@hk/platform/universal';
import { PgIdentifierChangeRepository } from './pg-identifier-changes';
import { accessTables, type AccessTables } from './access-schema';
import {
  createArgon2idPasswordHasher,
  createHmacOtpCodec,
  createNodeTokenCodec,
} from './node-crypto';
import {
  PgInviteRepository,
  PgInviteTokenDirectory,
  PgMembershipDirectory,
  PgMembershipRepository,
  PgRoleRepository,
  createPgAccessUnitOfWork,
} from './pg-access';
import {
  PgOtpRepository,
  PgPasswordAttemptsRepository,
  PgSessionRepository,
  PgUserRepository,
  createPgIdentityUnitOfWork,
} from './pg-repositories';
import { PgPinRepository, PgStepUpAttemptsRepository } from './pg-step-up';
import { PgPendingSignInRepository } from './pg-pending-sign-ins';
import { identityTables, type IdentityTables } from './schema';

/**
 * The journeys BizTrack's users take, end to end: every identity use case
 * wired together as a service would wire them, on a real PostgreSQL, with
 * the real hashing, one-time codes and tokens. Only the message senders are
 * fakes, so nothing leaves the machine.
 *
 * There is no HTTP layer yet (plan row 3.11), so "end to end" here means
 * from the use case a route will call, down to the database and back.
 *
 * Every name, phone number, address, password and PIN is invented.
 */
const ADA_PASSWORD = 'Sunrise42-blue'; // gitleaks:allow (made up for the tests)
const ADA_NEW_PASSWORD = 'Harbour77-green'; // gitleaks:allow (made up for the tests)
const MINA_PASSWORD = 'Meadow58-amber'; // gitleaks:allow (made up for the tests)
const MINA_PIN = '482915';

const ADA_PHONE = '+237600000001';
const CY_PHONE = '+237600000002';
const MINA_EMAIL = 'mina@example.test';

const TENANT = '018f0000-0000-7000-8000-00000000f001';
const SHOP: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const DEPOT: BusinessScope = {
  tenantId: TENANT,
  businessId: '018f0000-0000-7000-8000-00000000b002',
};
const LINK = 'https://app.example.test/invite/';
const MINUTE = 60_000;

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('identity, end to end', () => {
  let schema: TestSchema<
    IdentityTables &
      AccessTables & { accountAuditEvents: AccountAuditEventsTable }
  >;
  let accountLog: AuditLog;
  let database: Database;
  let clock: FixedClock;
  let sms: ReturnType<typeof createFakeSmsSender>;
  let email: ReturnType<typeof createFakeEmailSender>;
  let accounts: Accounts;
  let sessions: Sessions;
  let access: AccessService;
  let invites: InvitesService;
  let stepUp: StepUpService;

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      if (isDomainError(error)) return error.code;
      throw error;
    }
    return 'nothing was thrown';
  };

  /** The six-digit code in the last SMS or email. */
  const codeIn = (text: string | undefined): string =>
    /\b(\d{6})\b/.exec(text ?? '')?.[1] ?? '';
  const smsCode = (): string => codeIn(sms.last()?.text);
  const emailCode = (): string => codeIn(email.last()?.text);
  /** The invite token in a message. */
  const tokenIn = (text: string | undefined): string =>
    /invite\/(hki_[A-Za-z0-9_-]+)/.exec(text ?? '')?.[1] ?? '';

  const roleId = async (
    key: 'cashier' | 'manager',
    scope: BusinessScope = SHOP,
  ): Promise<string> =>
    (
      await createPgAccessUnitOfWork(database).tenant(scope, () =>
        new PgRoleRepository(schema.tables).findByKey(key),
      )
    )?.id as string;

  /** Whom a change of role signed out (ADR 0094). */
  let signOuts: ReturnType<typeof createRecordingMemberSessions>;

  /** Who a request is from: what the gateway does with each access token. */
  const whoIs = (accessToken: string) => sessions.authenticate({ accessToken });

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'flows',
      define: (pgSchema) => ({
        ...identityTables(pgSchema),
        ...accessTables(pgSchema),
        accountAuditEvents: accountAuditEventsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'flows-spec',
      maxConnections: 8,
    });

    clock = new FixedClock('2026-11-28T08:00:00.000Z');
    sms = createFakeSmsSender(clock);
    email = createFakeEmailSender(clock);
    const newId = createUuidV7Generator();
    const users = new PgUserRepository(schema.tables);
    // The real algorithm, with small settings so the test stays quick.
    const hasher = createArgon2idPasswordHasher({
      memoryKiB: 64,
      passes: 2,
      parallelism: 1,
    });
    // The trail of each account: sign-ins and the like, which happen
    // outside any business.
    accountLog = createAuditLog({
      store: new PgAccountAuditStore(schema.tables.accountAuditEvents),
      sha256: nodeSha256,
      clock,
      newId,
    });
    const identity = {
      audit: createAccountAudit(accountLog),
      users,
      otps: new PgOtpRepository(schema.tables),
      sessions: new PgSessionRepository(schema.tables),
      passwordAttempts: new PgPasswordAttemptsRepository(schema.tables),
      identifierChanges: new PgIdentifierChangeRepository(schema.tables),
      unitOfWork: createPgIdentityUnitOfWork(database),
      passwordHasher: hasher,
      otpCodec: createHmacOtpCodec(randomBytes(32)),
      messenger: createMessenger({
        sms,
        email,
        whatsapp: createFakeWhatsAppSender(clock),
      }),
      clock,
      newId,
      appName: 'HK',
      pendingSignIns: new PgPendingSignInRepository(schema.tables),
      authenticators: null,
    };
    const tokenCodec = createNodeTokenCodec();
    const business = {
      users,
      roles: new PgRoleRepository(schema.tables),
      memberships: new PgMembershipRepository(schema.tables),
      directory: new PgMembershipDirectory(schema.tables),
      unitOfWork: createPgAccessUnitOfWork(database),
      entitlements: createFixedEntitlements(['sales', 'pos', 'inventory']),
      clock,
      newId,
    };
    accounts = createAccounts(identity);
    sessions = createSessions({
      ...identity,
      tokenCodec,
      strongFactors: createFixedStrongFactors(),
    });
    signOuts = createRecordingMemberSessions();
    access = createAccess({ ...business, memberSessions: signOuts });
    invites = createInvites({
      ...business,
      invites: new PgInviteRepository(schema.tables),
      inviteTokens: new PgInviteTokenDirectory(schema.tables),
      tokenCodec,
      messenger: identity.messenger,
      businesses: {
        nameOf: async (scope) =>
          scope.businessId === SHOP.businessId ? 'Ada Shop' : 'Ada Depot',
      },
      appName: 'HK',
      inviteLink: (token) => `${LINK}${token}`,
    });
    stepUp = createStepUp({
      ...business,
      pins: new PgPinRepository(schema.tables, newId),
      stepUpAttempts: new PgStepUpAttemptsRepository(schema.tables, newId),
      pinHasher: hasher,
    });
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  // The steps below are one story and run in order, each building on the
  // last, as a person's first weeks with the product do.
  const ids = { ada: '', cy: '', mina: '' };
  const tokens = { ada: '', adaRefresh: '', cy: '', mina: '' };

  it('1. an owner signs up with a phone number, verifies it by SMS and signs in', async () => {
    const signedUp = await accounts.signUp({
      name: 'Ada Example',
      phone: '+237 600 000 001',
      password: ADA_PASSWORD,
      locale: 'en',
    });
    ids.ada = signedUp.userId;
    expect(signedUp.codeSent).toMatchObject({
      kind: 'phone',
      destination: '+237•••••001',
      channel: 'sms',
    });
    // Not verified yet: signing in is refused, with the same answer as a
    // wrong password.
    expect(
      await errorOf(() =>
        sessions.signInWithPassword({
          identifier: ADA_PHONE,
          password: ADA_PASSWORD,
        }),
      ),
    ).toBe(IDENTITY_ERRORS.CREDENTIALS_INVALID);

    const verified = await accounts.verifyCode({
      identifier: ADA_PHONE,
      code: smsCode(),
    });
    expect(verified).toMatchObject({ userId: ids.ada, complete: true });

    const signedIn = tokensOf(
      await sessions.signInWithPassword({
        identifier: ADA_PHONE,
        password: ADA_PASSWORD,
        deviceName: 'Ada’s phone',
      }),
    );
    tokens.ada = signedIn.accessToken;
    tokens.adaRefresh = signedIn.refreshToken;
    expect(await whoIs(tokens.ada)).toMatchObject({
      userId: ids.ada,
      method: 'password',
    });
  });

  it('2. she creates a business and enters it as its owner', async () => {
    // Tenancy (plan row 3.3) will do this when a business is created.
    await access.provisionBusiness({ scope: SHOP, ownerUserId: ids.ada });
    expect(await access.listBusinesses({ userId: ids.ada })).toEqual([SHOP]);
    const who = await access.authorize({
      userId: ids.ada,
      businessId: SHOP.businessId,
    });
    expect(who).toMatchObject({ isOwner: true, roleKey: 'owner' });
    expect(who.permissions).toEqual(
      expect.arrayContaining(['invoices:void', 'members:invite']),
    );
  });

  it('3. she invites a cashier by phone number; he signs up without a password and joins', async () => {
    clock.advance(5 * MINUTE);
    const invited = await invites.inviteMember({
      scope: SHOP,
      actorUserId: (await whoIs(tokens.ada)).userId,
      identifier: CY_PHONE,
      roleId: await roleId('cashier'),
    });
    expect(invited.sent).toMatchObject({ channel: 'sms' });
    const link = tokenIn(sms.last()?.text);

    // Cy opens the link before he has an account.
    expect(await invites.previewInvite({ token: link })).toMatchObject({
      businessName: 'Ada Shop',
      role: { name: 'Cashier' },
      destination: '+237•••••002',
    });

    // Phone first, no password: he will sign in with codes.
    const signedUp = await accounts.signUp({
      name: 'Cy Example',
      phone: CY_PHONE,
    });
    ids.cy = signedUp.userId;
    await accounts.verifyCode({ identifier: CY_PHONE, code: smsCode() });
    clock.advance(2 * MINUTE);
    await sessions.requestSignInCode({ identifier: CY_PHONE });
    const signedIn = tokensOf(
      await sessions.signInWithCode({
        identifier: CY_PHONE,
        code: smsCode(),
      }),
    );
    tokens.cy = signedIn.accessToken;
    expect(await whoIs(tokens.cy)).toMatchObject({
      userId: ids.cy,
      method: 'otp',
    });

    // Not a member until he accepts.
    expect(await access.listBusinesses({ userId: ids.cy })).toEqual([]);
    const membership = await invites.acceptInvite({
      token: link,
      userId: (await whoIs(tokens.cy)).userId,
    });
    expect(membership.status).toBe('active');
    expect(await access.listBusinesses({ userId: ids.cy })).toEqual([SHOP]);
    const who = await access.authorize({
      userId: ids.cy,
      businessId: SHOP.businessId,
    });
    expect(who.roleKey).toBe('cashier');
    expect(who.permissions).toContain('invoices:create');
    expect(who.permissions).not.toContain('invoices:void');
  });

  it('4. she invites a manager by email; the manager signs up with that address and joins', async () => {
    clock.advance(5 * MINUTE);
    await invites.inviteMember({
      scope: SHOP,
      actorUserId: ids.ada,
      identifier: MINA_EMAIL,
      roleId: await roleId('manager'),
    });
    const link = tokenIn(email.last()?.text);
    expect(link).toMatch(/^hki_/);

    const signedUp = await accounts.signUp({
      name: 'Mina Example',
      email: 'Mina@Example.test',
      password: MINA_PASSWORD,
      locale: 'fr',
    });
    ids.mina = signedUp.userId;
    expect(signedUp.codeSent.channel).toBe('email');
    // The link alone is not enough: the address must be verified first.
    expect(
      await errorOf(() =>
        invites.acceptInvite({ token: link, userId: ids.mina }),
      ),
    ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    await accounts.verifyCode({ identifier: MINA_EMAIL, code: emailCode() });

    // Someone else with the link cannot use it.
    expect(
      await errorOf(() =>
        invites.acceptInvite({ token: link, userId: ids.cy }),
      ),
    ).toBe(IDENTITY_ERRORS.INVITE_NOT_FOR_YOU);

    const signedIn = tokensOf(
      await sessions.signInWithPassword({
        identifier: MINA_EMAIL,
        password: MINA_PASSWORD,
      }),
    );
    tokens.mina = signedIn.accessToken;
    await invites.acceptInvite({ token: link, userId: ids.mina });
    const who = await access.authorize({
      userId: ids.mina,
      businessId: SHOP.businessId,
    });
    expect(who.roleKey).toBe('manager');
    expect(who.permissions).toContain('invoices:void');
    expect(
      await invites.listInvites({ scope: SHOP, actorUserId: ids.ada }),
    ).toEqual([]);
  });

  it('5. the manager sets a PIN and approves a void on the cashier’s till', async () => {
    const mina = await whoIs(tokens.mina);
    expect(
      await stepUp.setPin({
        scope: SHOP,
        userId: mina.userId,
        pin: MINA_PIN,
        // She has just signed in, which is the proof asked for.
        signedInAt: mina.signedInAt,
      }),
    ).toMatchObject({ isSet: true, version: 1 });

    // At the till, Cy needs a void approved.
    const approvers = await stepUp.listApprovers({
      scope: SHOP,
      requestedBy: ids.cy,
      permission: 'invoices:void',
    });
    expect(approvers.map((approver) => approver.name)).toEqual([
      'Mina Example',
    ]);

    expect(
      await errorOf(() =>
        stepUp.approve({
          scope: SHOP,
          requestedBy: ids.cy,
          deviceId: 'till-1',
          approverUserId: ids.mina,
          pin: '000001',
          permission: 'invoices:void',
        }),
      ),
    ).toBe(IDENTITY_ERRORS.PIN_INVALID);
    const approval = await stepUp.approve({
      scope: SHOP,
      requestedBy: ids.cy,
      deviceId: 'till-1',
      approverUserId: ids.mina,
      pin: MINA_PIN,
      permission: 'invoices:void',
    });
    expect(approval).toMatchObject({
      approverUserId: ids.mina,
      requestedBy: ids.cy,
      permission: 'invoices:void',
      deviceId: 'till-1',
    });
    // Cy's own session carried on throughout: nobody signed out.
    expect((await whoIs(tokens.cy)).userId).toBe(ids.cy);
  });

  it('6. the owner opens a second business and chooses between the two', async () => {
    await access.provisionBusiness({ scope: DEPOT, ownerUserId: ids.ada });
    expect(await access.listBusinesses({ userId: ids.ada })).toEqual([
      SHOP,
      DEPOT,
    ]);
    // The same session serves both: the business is named per request.
    for (const scope of [SHOP, DEPOT]) {
      expect(
        (
          await access.authorize({
            userId: (await whoIs(tokens.ada)).userId,
            businessId: scope.businessId,
          })
        ).businessId,
      ).toBe(scope.businessId);
    }
    // Her staff are not in the new one.
    expect(
      await errorOf(() =>
        access.authorize({ userId: ids.cy, businessId: DEPOT.businessId }),
      ),
    ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    expect(await access.listBusinesses({ userId: ids.cy })).toEqual([SHOP]);
  });

  it('7. a session is renewed, and a stolen refresh token ends it', async () => {
    clock.advance(20 * MINUTE);
    // The access token has run out after fifteen minutes.
    expect(await errorOf(() => whoIs(tokens.ada))).toBe(
      IDENTITY_ERRORS.SESSION_INVALID,
    );
    const renewed = await sessions.refresh({ refreshToken: tokens.adaRefresh });
    expect((await whoIs(renewed.accessToken)).userId).toBe(ids.ada);

    // The old refresh token turns up again, well after the retry window:
    // someone has a copy. The whole session ends.
    clock.advance(MINUTE);
    expect(
      await errorOf(() =>
        sessions.refresh({ refreshToken: tokens.adaRefresh }),
      ),
    ).toBe(IDENTITY_ERRORS.SESSION_INVALID);
    expect(await errorOf(() => whoIs(renewed.accessToken))).toBe(
      IDENTITY_ERRORS.SESSION_INVALID,
    );
  });

  it('8. she resets a forgotten password, and every session she had is ended', async () => {
    clock.advance(5 * MINUTE);
    const before = tokensOf(
      await sessions.signInWithPassword({
        identifier: ADA_PHONE,
        password: ADA_PASSWORD,
      }),
    );
    clock.advance(2 * MINUTE);
    await accounts.requestPasswordReset({ identifier: ADA_PHONE });
    await accounts.resetPassword({
      identifier: ADA_PHONE,
      code: smsCode(),
      newPassword: ADA_NEW_PASSWORD,
    });
    expect(await errorOf(() => whoIs(before.accessToken))).toBe(
      IDENTITY_ERRORS.SESSION_INVALID,
    );
    expect(
      await errorOf(() =>
        sessions.signInWithPassword({
          identifier: ADA_PHONE,
          password: ADA_PASSWORD,
        }),
      ),
    ).toBe(IDENTITY_ERRORS.CREDENTIALS_INVALID);
    const after = tokensOf(
      await sessions.signInWithPassword({
        identifier: ADA_PHONE,
        password: ADA_NEW_PASSWORD,
      }),
    );
    tokens.ada = after.accessToken;
    // Her place in her businesses is untouched by any of it.
    expect(await access.listBusinesses({ userId: ids.ada })).toHaveLength(2);
  });

  it('9. a suspended cashier is out on the next request, and signed out everywhere', async () => {
    const cyMembership = (
      await access.listMembers({ scope: SHOP, actorUserId: ids.ada })
    ).find((member) => member.userId === ids.cy);
    await access.suspendMember({
      scope: SHOP,
      actorUserId: ids.ada,
      membershipId: cyMembership?.id as string,
    });
    // Every session of his ends (ADR 0094); he can still sign in, to
    // whatever else he belongs to.
    expect(signOuts.ended).toEqual([
      { userId: ids.cy, reason: 'role_changed' },
    ]);
    const renewedCy = await sessions.requestSignInCode({
      identifier: CY_PHONE,
    });
    expect(renewedCy.kind).toBe('phone');
    // The business no longer lets him in, and no longer lists itself to him.
    expect(
      await errorOf(() =>
        access.authorize({ userId: ids.cy, businessId: SHOP.businessId }),
      ),
    ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    expect(await access.listBusinesses({ userId: ids.cy })).toEqual([]);
    // Nor can his till ask for approvals any more.
    expect(
      await errorOf(() =>
        stepUp.approve({
          scope: SHOP,
          requestedBy: ids.cy,
          deviceId: 'till-1',
          approverUserId: ids.mina,
          pin: MINA_PIN,
          permission: 'invoices:void',
        }),
      ),
    ).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
  });

  it('10. signing out ends the session', async () => {
    const ada = await whoIs(tokens.ada);
    await sessions.signOut({ userId: ada.userId, sessionId: ada.sessionId });
    expect(await errorOf(() => whoIs(tokens.ada))).toBe(
      IDENTITY_ERRORS.SESSION_INVALID,
    );
  });

  it('kept a trail of what happened to the owner’s account, which verifies', async () => {
    const scope = accountAuditScope(ids.ada);
    const events = await withSystemTransaction(database, () =>
      accountLog.list(scope),
    );
    expect(
      events.map((event) => [
        event.action,
        event.entityType,
        event.actor.type,
        event.details,
      ]),
    ).toEqual([
      // Step 1: she verified her phone number, then signed in.
      [
        'update',
        'core.user',
        'user',
        { change: 'identifier_verified', kind: 'phone', activated: true },
      ],
      ['login', 'core.session', 'user', { method: 'password' }],
      // Step 7: the copied refresh token ended that session.
      ['logout', 'core.session', 'system', { reason: 'reuse_detected' }],
      // Step 8: a new sign-in, the reset that ended it, the old password
      // tried and refused, and the sign-in with the new one.
      ['login', 'core.session', 'user', { method: 'password' }],
      [
        'update',
        'core.user',
        'user',
        { change: 'password_reset', sessionsEnded: 1 },
      ],
      [
        'login_failed',
        'core.user',
        'system',
        { method: 'password', locked: false },
      ],
      ['login', 'core.session', 'user', { method: 'password' }],
      // Step 10: she signed out.
      ['logout', 'core.session', 'user', { reason: 'signed_out' }],
    ]);
    expect(
      await withSystemTransaction(database, () => accountLog.verify(scope)),
    ).toMatchObject({ ok: true, checked: 8 });

    // The others have trails of their own, and hers holds nothing of theirs.
    for (const [userId, method] of [
      [ids.cy, 'otp'],
      [ids.mina, 'password'],
    ] as const) {
      const theirs = await withSystemTransaction(database, () =>
        accountLog.list(accountAuditScope(userId)),
      );
      expect(theirs.map((event) => event.action)).toEqual(['update', 'login']);
      expect(theirs[1]?.details).toEqual({ method });
    }
    const written = JSON.stringify(
      (
        await schema.admin.query(
          `select * from ${schema.name}.account_audit_events`,
        )
      ).rows,
    );
    expect(written).not.toMatch(/\+237|example\.test|Example/);
  });

  it('left no secret in the database', async () => {
    const everything: unknown[] = [];
    for (const name of [
      'users',
      'user_identifiers',
      'otp_challenges',
      'sessions',
      'session_token_pairs',
      'invites',
      'invite_tokens',
      'member_pins',
      'account_audit_events',
    ]) {
      everything.push(
        (await schema.admin.query(`select * from ${schema.name}.${name}`)).rows,
      );
    }
    const written = JSON.stringify(everything);
    for (const secret of [
      ADA_PASSWORD,
      ADA_NEW_PASSWORD,
      MINA_PASSWORD,
      MINA_PIN,
      tokens.cy,
      tokens.mina,
    ]) {
      expect(secret.length).toBeGreaterThan(5);
      expect(written).not.toContain(secret);
    }
    expect(written).not.toMatch(/hk[ari]_[A-Za-z0-9_-]{43}/);
  });
});
