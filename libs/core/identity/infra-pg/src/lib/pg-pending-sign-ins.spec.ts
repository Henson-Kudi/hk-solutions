import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccounts,
  createAuthenticators,
  createSessions,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  pendingSignInConformance,
  testSecretBox,
  type Accounts,
  type Sessions,
  type SignInResult,
  createFixedStrongFactors,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import {
  createDatabase,
  requireSystemTransaction,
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
import { sql } from 'drizzle-orm';
import { PgIdentifierChangeRepository } from './pg-identifier-changes';
import { createNodeTokenCodec } from './node-crypto';
import {
  PgAuthenticatorRepository,
  PgBackupCodeRepository,
} from './pg-authenticators';
import { PgPendingSignInRepository } from './pg-pending-sign-ins';
import {
  PgOtpRepository,
  PgPasswordAttemptsRepository,
  PgSessionRepository,
  PgUserRepository,
  createPgIdentityUnitOfWork,
} from './pg-repositories';
import { identityTables, type IdentityTables } from './schema';

// Every id, hash, phone number and password in this file is invented.
const PASSWORD = 'Harbour71-green'; // gitleaks:allow (made up for the tests)
const PHONE = '+237600000401';

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('pending sign-ins on PostgreSQL (ADR 0088)', () => {
  let schema: TestSchema<IdentityTables>;
  let database: Database;
  let pendingSignIns: PgPendingSignInRepository;

  const within = <T>(action: () => Promise<T>): Promise<T> =>
    withSystemTransaction(database, action);

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

  const query = async <Row>(statement: ReturnType<typeof sql>) =>
    (
      (await within(() => requireSystemTransaction().execute(statement))) as {
        rows: Row[];
      }
    ).rows;

  const ensureUser = async (userId: string): Promise<void> => {
    await query(sql`
      insert into ${table('users')} (id, name, locale, status, created_at)
      values (${userId}, 'Ada Example', 'en', 'active', now())
      on conflict (id) do nothing`);
  };

  const refusal = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      const cause = (error as { cause?: { message?: string } }).cause;
      return cause?.message ?? (error as Error).message;
    }
    return 'nothing was thrown';
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'pendingsignins',
      define: (pgSchema) => identityTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'pending-sign-ins-spec',
      maxConnections: 8,
    });
    pendingSignIns = new PgPendingSignInRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // Pending sign-ins and sessions go with their users; codes are kept
    // by phone number, so they are cleared on their own.
    await query(sql`delete from ${table('otp_challenges')}`);
    await query(sql`delete from ${table('users')}`);
  });

  describe('storage conformance', () => {
    for (const testCase of pendingSignInConformance) {
      it(testCase.name, () =>
        testCase.run({ pendingSignIns, within, ensureUser }),
      );
    }
  });

  describe('the tables', () => {
    const USER = '018f0000-0000-7000-8000-0000000000f2';

    const insertPending = (n: number, method: string, checks = 0) =>
      query(sql`
        insert into ${table('pending_sign_ins')}
          (id, token_hash, user_id, method, checks, created_at, expires_at)
        values (${`018f0000-0000-7000-8000-00000000d0d${n}`}, ${`hash-${n % 2}`},
                ${USER}, ${method}, ${checks}, now(), now())`);

    it.each([
      ['a first step nobody knows', 'passkey', 0, 'pending_sign_ins_method'],
      [
        'a negative count of wrong codes',
        'password',
        -1,
        'pending_sign_ins_checks',
      ],
    ])('refuses %s', async (_what, method, checks, constraint) => {
      await ensureUser(USER);
      expect(await refusal(() => insertPending(1, method, checks))).toContain(
        constraint,
      );
    });

    it('refuses two pending sign-ins with one token hash', async () => {
      await ensureUser(USER);
      await insertPending(1, 'password');
      expect(await refusal(() => insertPending(3, 'otp'))).toContain(
        'pending_sign_ins_token_hash_unique',
      );
    });

    it('refuses a session with a second step nobody knows', async () => {
      await ensureUser(USER);
      expect(
        await refusal(() =>
          query(sql`
            insert into ${table('sessions')}
              (id, user_id, method, second_step, created_at, last_used_at)
            values ('018f0000-0000-7000-8000-00000000e0e1', ${USER},
                    'password', 'sms', now(), now())`),
        ),
      ).toContain('sessions_second_step');
    });
  });

  describe('signing in in two steps, all on PostgreSQL', () => {
    let clock: FixedClock;
    let otpCodec: ReturnType<typeof createTestOtpCodec>;
    let totp: ReturnType<typeof createTestTotpEngine>;
    let accounts: Accounts;
    let sessions: Sessions;
    let secret: string;

    const appCode = (): string => totp.codeAt(secret, clock.now());
    const wrongAppCode = (n: number): string => {
      for (let i = n; ; i += 1) {
        const code = String(i).padStart(6, '0');
        if (totp.matchStep({ secret, code, at: clock.now() }) === null) {
          return code;
        }
      }
    };
    const tokenOf = (result: SignInResult): string => {
      if (result.outcome !== 'second_step') {
        throw new Error('the sign-in did not ask for a second step');
      }
      return result.secondStep.token;
    };
    const signIn = async (): Promise<string> =>
      tokenOf(
        await sessions.signInWithPassword({
          identifier: PHONE,
          password: PASSWORD,
        }),
      );
    const errorCode = async (action: () => Promise<unknown>) => {
      try {
        await action();
        return 'ok';
      } catch (error) {
        if (isDomainError(error)) return error.code;
        throw error;
      }
    };
    const sessionCount = async (): Promise<number> =>
      Number(
        (
          await query<{ n: number }>(
            sql`select count(*)::int as n from ${table('sessions')}`,
          )
        )[0]?.n,
      );

    beforeEach(async () => {
      clock = new FixedClock('2026-12-11T10:00:00.000Z');
      otpCodec = createTestOtpCodec();
      totp = createTestTotpEngine();
      const users = new PgUserRepository(schema.tables);
      const unitOfWork = createPgIdentityUnitOfWork(database);
      const authenticators = createAuthenticators({
        strongFactors: createFixedStrongFactors(),
        users,
        authenticators: new PgAuthenticatorRepository(schema.tables),
        backupCodes: new PgBackupCodeRepository(schema.tables),
        unitOfWork,
        totp,
        secretBox: testSecretBox,
        makeBackupCode: createTestBackupCodeMaker(),
        otpCodec,
        clock,
        appName: 'HK',
      });
      const shared = {
        users,
        otps: new PgOtpRepository(schema.tables),
        sessions: new PgSessionRepository(schema.tables),
        passwordAttempts: new PgPasswordAttemptsRepository(schema.tables),
        identifierChanges: new PgIdentifierChangeRepository(schema.tables),
        unitOfWork,
        passwordHasher: insecureTestPasswordHasher,
        otpCodec,
        messenger: createMessenger({
          sms: createFakeSmsSender(clock),
          whatsapp: createFakeWhatsAppSender(clock),
          email: createFakeEmailSender(clock),
        }),
        clock,
        newId: createUuidV7Generator(),
        appName: 'HK',
        pendingSignIns,
        authenticators,
      };
      accounts = createAccounts(shared);
      sessions = createSessions({
        strongFactors: createFixedStrongFactors(),
        ...shared,
        tokenCodec: createNodeTokenCodec(),
      });
      const { userId } = await accounts.signUp({
        name: 'Ada Example',
        phone: PHONE,
        password: PASSWORD,
      });
      await accounts.verifyCode({
        identifier: PHONE,
        code: otpCodec.issued.at(-1) as string,
      });
      const prepared = await authenticators.prepare({ userId });
      secret = prepared.secret;
      await authenticators.check({ userId, code: appCode() });
      await authenticators.turnOn({ userId });
      clock.advance(30_000);
    });

    it('keeps the second step on the session it starts', async () => {
      const token = await signIn();
      expect(token).toMatch(/^hks_/);
      const tokens = await sessions.finishSignIn({ token, code: appCode() });
      const rows = await query<{ method: string; second_step: string }>(
        sql`select method, second_step from ${table('sessions')}
            where id = ${tokens.sessionId}`,
      );
      expect(rows).toEqual([
        { method: 'password', second_step: 'authenticator' },
      ]);
      expect(
        await query(sql`select id from ${table('pending_sign_ins')}`),
      ).toEqual([]);
    });

    it('starts one session when one token is sent six times at once', async () => {
      const token = await signIn();
      const code = appCode();
      const answers = await Promise.all(
        Array.from({ length: 6 }, () =>
          errorCode(() => sessions.finishSignIn({ token, code })),
        ),
      );
      expect(answers.filter((answer) => answer === 'ok')).toHaveLength(1);
      expect(
        answers.filter(
          (answer) => answer === IDENTITY_ERRORS.SECOND_STEP_EXPIRED,
        ),
      ).toHaveLength(5);
      expect(await sessionCount()).toBe(1);
    });

    it('counts every wrong code sent at once, and locks at ten', async () => {
      // Three right passwords count three; then twelve wrong codes at once,
      // four on each token: seven are counted, and the rest find it locked.
      const tokens = [await signIn(), await signIn(), await signIn()];
      const answers = await Promise.all(
        Array.from({ length: 12 }, (_, n) =>
          errorCode(() =>
            sessions.finishSignIn({
              token: tokens[n % 3] as string,
              code: wrongAppCode(n * 1000),
            }),
          ),
        ),
      );
      expect(
        answers.filter(
          (answer) => answer === IDENTITY_ERRORS.SECOND_STEP_INVALID,
        ),
      ).toHaveLength(7);
      expect(
        answers.filter((answer) => answer === IDENTITY_ERRORS.ACCOUNT_LOCKED),
      ).toHaveLength(5);
      const [attempts] = await query<{ count: number }>(
        sql`select count from ${table('password_attempts')}`,
      );
      expect(attempts?.count).toBe(10);
      expect(await sessionCount()).toBe(0);
    });
  });
});
