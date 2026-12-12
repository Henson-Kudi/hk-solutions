import {
  createFakeEmailSender,
  createFakeSmsSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  createAccounts,
  createAuthenticators,
  createFakeBusinessOwnership,
  createRecordingRecoveryNotices,
  createRecordingSecurityAlerts,
  createRecovery,
  createSessions,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTotpEngine,
  insecureTestPasswordHasher,
  recoveryConformance,
  testSecretBox,
  tokensOf,
  type Recovery,
  createFixedStrongFactors,
} from '@hk/core/identity/application';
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
import { FixedClock, createUuidV7Generator } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { PgIdentifierChangeRepository } from './pg-identifier-changes';
import { createNodeTokenCodec } from './node-crypto';
import {
  PgAuthenticatorRepository,
  PgBackupCodeRepository,
} from './pg-authenticators';
import { PgPendingSignInRepository } from './pg-pending-sign-ins';
import { PgRecoveryRepository } from './pg-recoveries';
import {
  PgOtpRepository,
  PgPasskeyRepository,
  PgPasswordAttemptsRepository,
  PgSessionRepository,
  PgUserRepository,
  createPgIdentityUnitOfWork,
} from './pg-repositories';
import { identityTables, type IdentityTables } from './schema';

// Every id, hash, phone number and password in this file is invented.
const PASSWORD = 'Harbour71-green'; // gitleaks:allow (made up for the tests)
const PHONE = '+237600000701';
const HOUR_MS = 60 * 60 * 1000;

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('recoveries on PostgreSQL (ADR 0090)', () => {
  let schema: TestSchema<IdentityTables>;
  let database: Database;
  let recoveries: PgRecoveryRepository;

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
      prefix: 'recoveries',
      define: (pgSchema) => identityTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'recoveries-spec',
      maxConnections: 8,
    });
    recoveries = new PgRecoveryRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // Recoveries, sessions and passkeys go with their users; codes are kept
    // by phone number, so they are cleared on their own.
    await query(sql`delete from ${table('otp_challenges')}`);
    await query(sql`delete from ${table('users')}`);
  });

  describe('storage conformance', () => {
    for (const testCase of recoveryConformance) {
      it(testCase.name, () => testCase.run({ recoveries, within, ensureUser }));
    }
  });

  describe('the table', () => {
    const USER = '018f0000-0000-7000-8000-0000000000f3';

    const insert = (row: {
      kind?: string;
      status?: string;
      ended?: boolean;
      cancelledBy?: string | null;
      readyHours?: number;
      expiresHours?: number;
    }) =>
      query(sql`
        insert into ${table('recovery_requests')}
          (id, user_id, identifier_kind, identifier_value, cancel_token_hash,
           status, started_at, ready_at, expires_at, ended_at, cancelled_by)
        values ('018f0000-0000-7000-8000-00000000a0a1', ${USER},
                ${row.kind ?? 'phone'}, ${PHONE}, 'hash-1',
                ${row.status ?? 'open'},
                '2026-12-11T10:00:00Z',
                ${new Date(Date.parse('2026-12-11T10:00:00Z') + (row.readyHours ?? 72) * HOUR_MS).toISOString()},
                ${new Date(Date.parse('2026-12-11T10:00:00Z') + (row.expiresHours ?? 240) * HOUR_MS).toISOString()},
                ${row.ended ? '2026-12-11T11:00:00Z' : null},
                ${row.cancelledBy ?? null})`);

    it.each([
      [
        'an identifier of no known kind',
        { kind: 'fax' },
        'recovery_requests_kind',
      ],
      [
        'a status nobody knows',
        { status: 'paused', ended: true },
        'recovery_requests_status',
      ],
      ['an open one with an end', { ended: true }, 'recovery_requests_ended'],
      [
        'an ended one with no end',
        { status: 'completed' },
        'recovery_requests_ended',
      ],
      [
        'a canceller nobody knows',
        { status: 'cancelled', ended: true, cancelledBy: 'staff' },
        'recovery_requests_cancelled_by',
      ],
      [
        'a cancelled one with no canceller',
        { status: 'cancelled', ended: true },
        'recovery_requests_canceller',
      ],
      [
        'a canceller on one not cancelled',
        { status: 'completed', ended: true, cancelledBy: 'link' },
        'recovery_requests_canceller',
      ],
      ['no wait', { readyHours: 0 }, 'recovery_requests_times'],
      [
        'an end before it is ready',
        { expiresHours: 72 },
        'recovery_requests_times',
      ],
    ])('refuses %s', async (_what, row, constraint) => {
      await ensureUser(USER);
      expect(await refusal(() => insert(row))).toContain(constraint);
    });

    it('refuses a code or a session end it does not know, and takes the new ones', async () => {
      await ensureUser(USER);
      await query(sql`
        insert into ${table('otp_challenges')}
          (id, user_id, identifier_kind, identifier_value, purpose, channel,
           code_hash, created_at, expires_at)
        values ('018f0000-0000-7000-8000-00000000a0b1', ${USER}, 'phone',
                ${PHONE}, 'recovery', 'sms', 'hash', now(), now())`);
      expect(
        await refusal(() =>
          query(sql`
            insert into ${table('otp_challenges')}
              (id, user_id, identifier_kind, identifier_value, purpose,
               channel, code_hash, created_at, expires_at)
            values ('018f0000-0000-7000-8000-00000000a0b2', ${USER}, 'phone',
                    ${PHONE}, 'takeover', 'sms', 'hash', now(), now())`),
        ),
      ).toContain('otp_challenges_purpose');
      await query(sql`
        insert into ${table('sessions')}
          (id, user_id, method, created_at, last_used_at, revoked_at,
           revoke_reason)
        values ('018f0000-0000-7000-8000-00000000a0c1', ${USER}, 'password',
                now(), now(), now(), 'recovered')`);
      expect(
        await refusal(() =>
          query(sql`
            insert into ${table('sessions')}
              (id, user_id, method, created_at, last_used_at, revoked_at,
               revoke_reason)
            values ('018f0000-0000-7000-8000-00000000a0c2', ${USER},
                    'password', now(), now(), now(), 'taken_over')`),
        ),
      ).toContain('sessions_revoke_reason');
    });
  });

  describe('a whole recovery, all on PostgreSQL', () => {
    let clock: FixedClock;
    let otpCodec: ReturnType<typeof createTestOtpCodec>;
    let recovery: Recovery;
    let notices: ReturnType<typeof createRecordingRecoveryNotices>;
    let userId: string;
    let signIn: () => Promise<string>;

    const lastCode = (): string => otpCodec.issued.at(-1) as string;

    beforeEach(async () => {
      clock = new FixedClock('2026-12-11T10:00:00.000Z');
      otpCodec = createTestOtpCodec();
      const totp = createTestTotpEngine();
      const users = new PgUserRepository(schema.tables);
      const unitOfWork = createPgIdentityUnitOfWork(database);
      const authenticatorRepository = new PgAuthenticatorRepository(
        schema.tables,
      );
      const backupCodes = new PgBackupCodeRepository(schema.tables);
      const authenticators = createAuthenticators({
        strongFactors: createFixedStrongFactors(),
        users,
        authenticators: authenticatorRepository,
        backupCodes,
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
      };
      const tokenCodec = createNodeTokenCodec();
      const accounts = createAccounts({ ...shared, authenticators: null });
      // Sign-in in one step: this is about recovery, not sign-in.
      const sessions = createSessions({
        strongFactors: createFixedStrongFactors(),
        ...shared,
        tokenCodec,
        pendingSignIns: new PgPendingSignInRepository(schema.tables),
        authenticators: null,
      });
      notices = createRecordingRecoveryNotices();
      recovery = createRecovery({
        ...shared,
        recoveries,
        authenticators: authenticatorRepository,
        backupCodes,
        passkeys: new PgPasskeyRepository(schema.tables),
        tokenCodec,
        ownership: createFakeBusinessOwnership(),
        notices,
        alerts: createRecordingSecurityAlerts(),
      });
      ({ userId } = await accounts.signUp({
        name: 'Ada Example',
        phone: PHONE,
        password: PASSWORD,
      }));
      await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
      const prepared = await authenticators.prepare({ userId });
      await authenticators.check({
        userId,
        code: totp.codeAt(prepared.secret, clock.now()),
      });
      await authenticators.turnOn({ userId });
      await query(sql`
        insert into ${table('passkeys')}
          (id, user_id, credential_id, public_key, sign_count, transports,
           multi_device, backed_up, name, created_at)
        values ('018f0000-0000-7000-8000-00000000a0d1', ${userId},
                'credential-1', 'public-key-1', 0, '{internal}', true, true,
                'Work phone', now())`);
      signIn = async () =>
        tokensOf(
          await sessions.signInWithPassword({
            identifier: PHONE,
            password: PASSWORD,
          }),
        ).sessionId;
    });

    const count = async (name: string): Promise<number> =>
      Number(
        (
          await query<{ n: number }>(
            sql`select count(*)::int as n from ${table(name)} where user_id = ${userId}`,
          )
        )[0]?.n,
      );

    it('starts, waits, and removes every strong factor and session', async () => {
      const sessionId = await signIn();
      await recovery.requestRecoveryCode({ identifier: PHONE });
      const view = await recovery.startRecovery({
        identifier: PHONE,
        code: lastCode(),
      });
      const notice = notices.sent[0];
      expect(notice?.kind === 'started' && notice.cancelToken).toMatch(
        /^hkc_[A-Za-z0-9_-]{43}$/,
      );

      clock.advance(72 * HOUR_MS);
      await recovery.requestRecoveryCode({ identifier: PHONE });
      expect(
        await recovery.completeRecovery({
          identifier: PHONE,
          code: lastCode(),
        }),
      ).toEqual({ userId, removedPasskeys: 1 });

      expect(await count('passkeys')).toBe(0);
      expect(await count('authenticators')).toBe(0);
      expect(await count('backup_codes')).toBe(0);
      expect(
        await query(sql`
          select revoke_reason from ${table('sessions')}
          where id = ${sessionId}`),
      ).toEqual([{ revoke_reason: 'recovered' }]);
      expect(
        await query(sql`
          select status, cancelled_by, cancel_token_hash
          from ${table('recovery_requests')} where id = ${view.recoveryId}`),
      ).toEqual([
        {
          status: 'completed',
          cancelled_by: null,
          // A hash, not the token.
          cancel_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ]);
    });

    it('takes a cancel and a completion that arrive together one after the other', async () => {
      await recovery.requestRecoveryCode({ identifier: PHONE });
      await recovery.startRecovery({ identifier: PHONE, code: lastCode() });
      const notice = notices.sent[0];
      const token = notice?.kind === 'started' ? notice.cancelToken : '';
      clock.advance(72 * HOUR_MS);
      await recovery.requestRecoveryCode({ identifier: PHONE });
      const outcomes = await Promise.allSettled([
        recovery.completeRecovery({ identifier: PHONE, code: lastCode() }),
        recovery.cancelRecoveryByLink({ token }),
      ]);
      const [status] = await query<{ status: string }>(sql`
        select status from ${table('recovery_requests')}
        where user_id = ${userId}`);
      // Whichever came first won; the other saw it already ended.
      if (status?.status === 'completed') {
        expect(outcomes[0].status).toBe('fulfilled');
        expect(outcomes[1].status).toBe('rejected');
        expect(await count('passkeys')).toBe(0);
      } else {
        expect(status?.status).toBe('cancelled');
        expect(outcomes[1].status).toBe('fulfilled');
        expect(outcomes[0].status).toBe('rejected');
        expect(await count('passkeys')).toBe(1);
      }
    });
  });
});
