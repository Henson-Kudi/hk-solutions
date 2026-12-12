import {
  createFakeSmsSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccess,
  createFixedEntitlements,
  createSessions,
  createStrongFactors,
  createTestOtpCodec,
  insecureTestPasswordHasher,
  type AccessService,
  type BusinessScope,
  type Sessions,
  type StrongFactors,
} from '@hk/core/identity/application';
import { createDatabase, type Database } from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock, createUuidV7Generator } from '@hk/platform/universal';
import { accessTables } from './access-schema';
import { createNodeTokenCodec } from './node-crypto';
import {
  PgMembershipDirectory,
  PgMembershipRepository,
  PgRoleRepository,
  createPgAccessUnitOfWork,
} from './pg-access';
import { PgAuthenticatorRepository } from './pg-authenticators';
import { PgPendingSignInRepository } from './pg-pending-sign-ins';
import {
  PgOtpRepository,
  PgPasskeyRepository,
  PgPasswordAttemptsRepository,
  PgSessionRepository,
  PgUserRepository,
  createPgIdentityUnitOfWork,
} from './pg-repositories';
import { identityTables } from './schema';

/**
 * A passkey or the authenticator, required (ADR 0094), on the real
 * database: the directory carries each role's mark, a sign-in reads it
 * outside any business, and a change of role ends sessions in the table.
 * Needs HK_TEST_DATABASE_URL.
 *
 * Every name, phone number, password and id here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const PASSWORD = 'Meadow63-violet'; // gitleaks:allow (made up for the tests)
const SHOP: BusinessScope = {
  tenantId: '018f0000-0000-7000-8000-00000000f0a1',
  businessId: '018f0000-0000-7000-8000-00000000b0a1',
};

describeWithPostgres('strong factors on PostgreSQL (ADR 0094)', () => {
  let schema: TestSchema<ReturnType<typeof tables>>;
  let database: Database;
  let sessions: Sessions;
  let access: AccessService;
  let factors: StrongFactors;
  let people = 0;
  const newId = createUuidV7Generator();
  const clock = new FixedClock('2026-12-12T09:00:00.000Z');
  const tables = (pgSchema: Parameters<typeof identityTables>[0]) => ({
    ...identityTables(pgSchema),
    ...accessTables(pgSchema),
  });

  const identityWork = () => createPgIdentityUnitOfWork(database);

  /** An account with a verified phone and a password. */
  const person = async (): Promise<{ userId: string; phone: string }> => {
    people += 1;
    const phone = `+2376000030${String(people).padStart(2, '0')}`;
    const users = new PgUserRepository(schema.tables);
    const passwordHash = await insecureTestPasswordHasher.hash(PASSWORD);
    const userId = newId();
    await identityWork().run(async () => {
      await users.create({
        id: userId,
        name: 'Noa Example',
        locale: 'en',
        identifiers: [{ kind: 'phone', value: phone }],
        passwordHash,
        createdAt: clock.now().toISOString(),
      });
      await users.markIdentifierVerified(
        userId,
        { kind: 'phone', value: phone },
        clock.now().toISOString(),
      );
    });
    return { userId, phone };
  };

  const signIn = (phone: string) =>
    sessions.signInWithPassword({ identifier: phone, password: PASSWORD });

  const revokeReasonOf = async (sessionId: string) =>
    (
      await schema.admin.query(
        `select revoke_reason from ${schema.name}.sessions where id = $1`,
        [sessionId],
      )
    ).rows[0]?.revoke_reason ?? null;

  const givePasskey = (userId: string) =>
    identityWork().run(() =>
      new PgPasskeyRepository(schema.tables).create({
        id: newId(),
        userId,
        credentialId: `credential-${newId()}`,
        publicKey: 'public-key',
        signCount: 0,
        transports: ['internal'],
        multiDevice: true,
        backedUp: true,
        name: 'Phone',
        createdAt: clock.now().toISOString(),
        lastUsedAt: null,
      }),
    );

  let owner: { userId: string; phone: string };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'strongfactors',
      define: tables,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'strong-factors-spec',
      maxConnections: 4,
    });
    const accessUnitOfWork = createPgAccessUnitOfWork(database);
    const directory = new PgMembershipDirectory(schema.tables);
    const sessionRows = new PgSessionRepository(schema.tables);
    factors = createStrongFactors({
      unitOfWork: identityWork(),
      accessUnitOfWork,
      directory,
      passkeys: new PgPasskeyRepository(schema.tables),
      authenticators: new PgAuthenticatorRepository(schema.tables),
      sessions: sessionRows,
      clock,
      onFailure: () => undefined,
    });
    sessions = createSessions({
      users: new PgUserRepository(schema.tables),
      otps: new PgOtpRepository(schema.tables),
      sessions: sessionRows,
      passwordAttempts: new PgPasswordAttemptsRepository(schema.tables),
      unitOfWork: identityWork(),
      passwordHasher: insecureTestPasswordHasher,
      otpCodec: createTestOtpCodec(),
      tokenCodec: createNodeTokenCodec(),
      messenger: createMessenger({ sms: createFakeSmsSender(clock) }),
      clock,
      newId,
      appName: 'HK',
      pendingSignIns: new PgPendingSignInRepository(schema.tables),
      authenticators: null,
      strongFactors: factors,
    });
    access = createAccess({
      users: new PgUserRepository(schema.tables),
      roles: new PgRoleRepository(schema.tables),
      memberships: new PgMembershipRepository(schema.tables),
      directory,
      unitOfWork: accessUnitOfWork,
      entitlements: createFixedEntitlements(['sales', 'pos']),
      memberSessions: factors,
      clock,
      newId,
    });
    owner = await person();
    await access.provisionBusiness({ scope: SHOP, ownerUserId: owner.userId });
  }, 120_000);

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  it('holds an owner with neither to a setup-only session, until a passkey is added', async () => {
    const signedIn = await signIn(owner.phone);
    expect(signedIn.outcome).toBe('setup_required');
    if (signedIn.outcome !== 'setup_required') return;
    const asked = () =>
      sessions.authenticate({ accessToken: signedIn.accessToken });
    expect((await asked()).setupOnly).toBe(true);

    await givePasskey(owner.userId);
    expect((await asked()).setupOnly).toBe(false);
    expect((await signIn(owner.phone)).outcome).toBe('signed_in');
  });

  it('lets someone with an unmarked role in, and holds them back once it is marked', async () => {
    const role = await access.createRole({
      scope: SHOP,
      actorUserId: owner.userId,
      name: 'Counter',
      permissions: ['invoices:view'],
    });
    const clerk = await person();
    const withKey = await person();
    for (const who of [clerk, withKey]) {
      await access.addMember({
        scope: SHOP,
        actorUserId: owner.userId,
        userId: who.userId,
        roleId: role.id,
      });
    }
    await givePasskey(withKey.userId);
    const clerkIn = await signIn(clerk.phone);
    const keyIn = await signIn(withKey.phone);
    expect(clerkIn.outcome).toBe('signed_in');
    if (clerkIn.outcome !== 'signed_in' || keyIn.outcome !== 'signed_in') {
      throw new Error('expected both signed in');
    }

    await access.updateRole({
      scope: SHOP,
      actorUserId: owner.userId,
      roleId: role.id,
      requiresStrongFactor: true,
    });

    // The one with neither is signed out; the one with a passkey is not.
    expect(await revokeReasonOf(clerkIn.sessionId)).toBe(
      'strong_factor_required',
    );
    expect(await revokeReasonOf(keyIn.sessionId)).toBeNull();
    expect((await signIn(clerk.phone)).outcome).toBe('setup_required');
  });

  it('ends every session of a member whose role changes', async () => {
    const plain = await access.createRole({
      scope: SHOP,
      actorUserId: owner.userId,
      name: 'Stock',
      permissions: ['invoices:view'],
    });
    const other = await access.createRole({
      scope: SHOP,
      actorUserId: owner.userId,
      name: 'Floor',
      permissions: ['invoices:view'],
    });
    const worker = await person();
    const membership = await access.addMember({
      scope: SHOP,
      actorUserId: owner.userId,
      userId: worker.userId,
      roleId: plain.id,
    });
    const first = await signIn(worker.phone);
    const second = await signIn(worker.phone);
    if (first.outcome !== 'signed_in' || second.outcome !== 'signed_in') {
      throw new Error('expected both signed in');
    }

    await access.changeMemberRole({
      scope: SHOP,
      actorUserId: owner.userId,
      membershipId: membership.id,
      roleId: other.id,
    });

    expect(await revokeReasonOf(first.sessionId)).toBe('role_changed');
    expect(await revokeReasonOf(second.sessionId)).toBe('role_changed');
    expect(await factors.isRequired(worker.userId)).toBe(false);
  });
});
