import {
  createFakeEmailSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTokenCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  testSecretBox,
} from '@hk/core/identity/application';
import {
  createRecordingPlatformTrail,
  createStaff,
  staffConformance,
  type StaffActor,
  type StaffService,
} from '@hk/core/staff/application';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import {
  createDatabase,
  findTenantSchemaViolations,
  tablesOf,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import { pgSchema } from 'drizzle-orm/pg-core';

const LINK = 'https://admin.example.test/join#';
import { createPgStaffStore } from './pg-staff';
import { STAFF_GLOBAL_TABLES, staffTables, type StaffTables } from './schema';

/**
 * HK's staff on a real PostgreSQL (ADR 0120): HK_TEST_DATABASE_URL, or
 * `pnpm infra:up` locally. CI always has one. Every name, email, id and
 * password is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Lantern42-quiet'; // gitleaks:allow (made up for the tests)

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    const cause = (error as { cause?: { message?: string } }).cause;
    return cause?.message ?? (error as Error).message;
  }
  return 'nothing was thrown';
};

describe('the staff tables', () => {
  it('are all outside the tenancy rules, and listed as such', () => {
    // Built against a schema object only, no database needed.
    const tables = staffTables(pgSchema('core'));
    const flagged = new Set(
      findTenantSchemaViolations(tablesOf(tables)).map(
        (violation) => violation.table,
      ),
    );
    expect([...flagged].sort()).toEqual(
      STAFF_GLOBAL_TABLES.map((name) => `core.${name}`).sort(),
    );
  });
});

describeWithPostgres('HK staff on PostgreSQL', () => {
  let schema: TestSchema<StaffTables>;
  let database: Database;
  let store: ReturnType<typeof createPgStaffStore>;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'staff',
      define: (pgSchema) => staffTables(pgSchema),
    });
    database = createDatabase({ url: schema.appUrl, name: 'staff-spec' });
    store = createPgStaffStore(schema.tables, database);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.admin.query(
      `truncate ${STAFF_GLOBAL_TABLES.map((name) => `${schema.name}.${name}`).join(', ')} cascade`,
    );
  });

  describe('conformance', () => {
    for (const testCase of staffConformance) {
      it(testCase.name, () =>
        testCase.run({
          ...store,
          within: (action) => withSystemTransaction(database, action),
        }),
      );
    }
  });

  describe('the staff service', () => {
    let now: Date;
    let service: StaffService;
    let totp: ReturnType<typeof createTestTotpEngine>;
    let backupCodes: ReturnType<typeof createTestBackupCodeMaker>;
    let ids: number;
    let email: ReturnType<typeof createFakeEmailSender>;

    beforeEach(() => {
      email = createFakeEmailSender();
      now = new Date('2026-12-25T10:00:00.000Z');
      ids = 0;
      totp = createTestTotpEngine();
      backupCodes = createTestBackupCodeMaker();
      service = createStaff({
        ...store,
        trail: createRecordingPlatformTrail(),
        passwordHasher: insecureTestPasswordHasher,
        totp,
        secretBox: testSecretBox,
        tokens: createTestTokenCodec(),
        otpCodec: createTestOtpCodec(),
        makeBackupCode: backupCodes,
        clock: { now: () => new Date(now.getTime()) },
        newId: () =>
          `019400d0-0000-7000-8000-${(ids += 1).toString(16).padStart(12, '0')}`,
        issuer: 'HK staff',
        messenger: createMessenger({ email }),
        inviteLink: (token) => `${LINK}${token}`,
        appName: 'HK',
      });
    });

    /** The token of the last invitation emailed to `to`. */
    const emailedToken = (to: string): string => {
      const message = [...email.sent].reverse().find((sent) => sent.to === to);
      const line = message?.text
        .split('\n')
        .find((text) => text.startsWith(LINK));
      if (!line) throw new Error('No invitation emailed.');
      return line.slice(LINK.length);
    };

    const later = (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    };
    const secretOf = async (staffId: string) => {
      const found = await withSystemTransaction(database, () =>
        store.secrets.findAuthenticator(staffId),
      );
      if (!found) throw new Error('No authenticator.');
      return testSecretBox.open(found.secret);
    };
    const join = async (token: string) => {
      const opened = await service.openInvite({ token });
      return service.acceptInvite({
        token,
        password: PASSWORD,
        code: totp.codeAt(opened.secret, now),
      });
    };
    const signIn = async (email: string, staffId: string) => {
      const { signInToken } = await service.signIn({
        email,
        password: PASSWORD,
      });
      later(30);
      return service.completeSignIn({
        signInToken,
        code: totp.codeAt(await secretOf(staffId), now),
      });
    };
    const firstAdmin = async () => {
      const { token } = await service.startPlatform({
        email: 'ada@example.test',
        name: 'Ada Example',
      });
      const { staffId } = await join(token);
      const tokens = await signIn('ada@example.test', staffId);
      const actor: StaffActor = await service.authenticate({
        accessToken: tokens.accessToken,
      });
      return { staffId, tokens, actor };
    };
    const invited = async (actor: StaffActor, roleId: string, n: number) => {
      const address = `staff${n}@example.test`;
      await service.invite({
        actor,
        email: address,
        name: `Staff Example ${n}`,
        roleId,
      });
      const { staffId } = await join(emailedToken(address));
      return { staffId, email: address };
    };

    it('starts the platform, signs in, refreshes and signs out', async () => {
      const { staffId, tokens } = await firstAdmin();
      const next = await service.refresh({ refreshToken: tokens.refreshToken });
      expect(
        (await service.authenticate({ accessToken: next.accessToken })).staffId,
      ).toBe(staffId);
      await service.signOut({ accessToken: next.accessToken });
      expect(
        await codeOf(() =>
          service.authenticate({ accessToken: next.accessToken }),
        ),
      ).toBe(STAFF_ERRORS.TOKEN_INVALID);
    });

    it('starts one session from one sign-in, even with four good codes sent at once', async () => {
      const { staffId } = await firstAdmin();
      const { signInToken } = await service.signIn({
        email: 'ada@example.test',
        password: PASSWORD,
      });
      later(30);
      const code = totp.codeAt(await secretOf(staffId), now);
      // An authenticator code and three different backup codes, all at once.
      const results = await Promise.allSettled([
        service.completeSignIn({ signInToken, code }),
        ...backupCodes.made
          .slice(0, 3)
          .map((backup) =>
            service.completeSignIn({ signInToken, code: backup }),
          ),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
    });

    it('rotates a pair once when one refresh token is sent twice at once', async () => {
      const { tokens } = await firstAdmin();
      const results = await Promise.all([
        service.refresh({ refreshToken: tokens.refreshToken }),
        service.refresh({ refreshToken: tokens.refreshToken }),
      ]);
      // The second is the lost-reply retry, answered within the grace: one
      // pair is current, and the session is still open.
      const live = await Promise.allSettled(
        results.map((pair) =>
          service.authenticate({ accessToken: pair.accessToken }),
        ),
      );
      expect(
        live.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
    });

    it('makes every change to staff wait for the directory lock, so two admins cannot both demote each other', async () => {
      const admin = await firstAdmin();
      const [adminRole] = await service.listRoles({ actor: admin.actor });
      const viewer = await service.createRole({
        actor: admin.actor,
        name: 'Viewer',
        permissions: ['platform:staff.view'],
      });
      const bea = await invited(admin.actor, adminRole?.id ?? '', 1);

      // Another transaction holds the lock, as a second change would.
      let release = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = withSystemTransaction(database, async () => {
        await store.staff.lockDirectory();
        holding();
        await released;
      });
      await held;

      let done = false;
      const change = service
        .changeStaff({
          actor: admin.actor,
          staffId: bea.staffId,
          change: 'role',
          roleId: viewer.id,
        })
        .then(() => {
          done = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      release();
      await holder;
      await change;
      expect(done).toBe(true);
      // Bea is a viewer now; Ada is the one administrator left.
      expect(
        await withSystemTransaction(database, () =>
          store.staff.countActiveWithRole(adminRole?.id ?? ''),
        ),
      ).toBe(1);
    });

    it('keeps a role that a removed staff member held: it is part of their record', async () => {
      const admin = await firstAdmin();
      const viewer = await service.createRole({
        actor: admin.actor,
        name: 'Viewer',
        permissions: ['platform:staff.view'],
      });
      const bea = await invited(admin.actor, viewer.id, 1);
      await service.changeStaff({
        actor: admin.actor,
        staffId: bea.staffId,
        change: 'remove',
      });
      expect(
        await codeOf(() =>
          service.deleteRole({ actor: admin.actor, roleId: viewer.id }),
        ),
      ).toBe(STAFF_ERRORS.ROLE_IN_USE);
    });
  });
});
