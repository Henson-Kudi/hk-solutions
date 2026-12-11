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
  createIdentifierChanges,
  createRecordingIdentifierChangeNotices,
  createRecordingRecoveryNotices,
  createRecordingSecurityAlerts,
  createRecovery,
  createSessions,
  createTestBackupCodeMaker,
  createTestOtpCodec,
  createTestTotpEngine,
  identifierChangeConformance,
  insecureTestPasswordHasher,
  testSecretBox,
  tokensOf,
  type Accounts,
  type IdentifierChanges,
  type Recovery,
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
import { createNodeTokenCodec } from './node-crypto';
import {
  PgAuthenticatorRepository,
  PgBackupCodeRepository,
} from './pg-authenticators';
import { PgIdentifierChangeRepository } from './pg-identifier-changes';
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

// Every id, hash, phone number, email and password in this file is invented.
const PASSWORD = 'Meadow42-copper'; // gitleaks:allow (made up for the tests)
const PHONE = '+237600000801';
const NEW_PHONE = '+237600000802';
const THIRD_PHONE = '+237600000803';
const DAY_MS = 24 * 60 * 60 * 1000;

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres(
  'changes of phone number or email on PostgreSQL (ADR 0092)',
  () => {
    let schema: TestSchema<IdentityTables>;
    let database: Database;
    let changeRepository: PgIdentifierChangeRepository;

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
        prefix: 'identifierchanges',
        define: (pgSchema) => identityTables(pgSchema),
      });
      database = createDatabase({
        url: schema.appUrl,
        name: 'identifier-changes-spec',
        maxConnections: 8,
      });
      changeRepository = new PgIdentifierChangeRepository(schema.tables);
    });

    afterAll(async () => {
      await database?.close();
      await schema?.drop();
    });

    beforeEach(async () => {
      // Changes, sessions and identifiers go with their users; codes are kept
      // by phone number, so they are cleared on their own.
      await query(sql`delete from ${table('otp_challenges')}`);
      await query(sql`delete from ${table('users')}`);
    });

    describe('storage conformance', () => {
      for (const testCase of identifierChangeConformance) {
        it(testCase.name, () =>
          testCase.run({ changes: changeRepository, within, ensureUser }),
        );
      }
    });

    it('locks the person while it looks for their change, so two changes are taken one after the other', async () => {
      const PERSON = '018f0000-0000-7000-8000-0000000000f5';
      await ensureUser(PERSON);
      await within(async () => {
        await changeRepository.findUnsettledFor(
          PERSON,
          'phone',
          new Date().toISOString(),
        );
        // Another connection, while this transaction is still open.
        const other = await refusal(() =>
          schema.admin.query(
            `select id from ${schema.name}.users where id = $1 for update nowait`,
            [PERSON],
          ),
        );
        expect(other).toContain('could not obtain lock');
      });
    });

    describe('the table', () => {
      const USER = '018f0000-0000-7000-8000-0000000000f4';

      const insert = (row: {
        kind?: string;
        status?: string;
        cancelled?: boolean;
        oldValue?: string | null;
        settleDays?: number;
      }) =>
        query(sql`
        insert into ${table('identifier_changes')}
          (id, user_id, kind, old_value, new_value, cancel_token_hash,
           status, made_at, settles_at, cancelled_at)
        values ('018f0000-0000-7000-8000-00000000b0b1', ${USER},
                ${row.kind ?? 'phone'},
                ${row.oldValue === undefined ? PHONE : row.oldValue},
                ${NEW_PHONE}, 'hash-1', ${row.status ?? 'made'},
                '2026-12-12T10:00:00Z',
                ${new Date(Date.parse('2026-12-12T10:00:00Z') + (row.settleDays ?? 7) * DAY_MS).toISOString()},
                ${row.cancelled ? '2026-12-13T10:00:00Z' : null})`);

      it.each([
        [
          'an identifier of no known kind',
          { kind: 'fax' },
          'identifier_changes_kind',
        ],
        [
          'a status nobody knows',
          { status: 'paused' },
          'identifier_changes_status',
        ],
        [
          'a cancelled one with no time',
          { status: 'cancelled' },
          'identifier_changes_cancelled',
        ],
        [
          'a time of cancelling on one made',
          { cancelled: true },
          'identifier_changes_cancelled',
        ],
        [
          'a change to what it replaced',
          { oldValue: NEW_PHONE },
          'identifier_changes_values',
        ],
        ['no seven days', { settleDays: 0 }, 'identifier_changes_times'],
      ])('refuses %s', async (_what, row, constraint) => {
        await ensureUser(USER);
        expect(await refusal(() => insert(row))).toContain(constraint);
      });

      it('takes an addition, with nothing replaced', async () => {
        await ensureUser(USER);
        await insert({ oldValue: null });
        expect(
          await query(
            sql`select old_value from ${table('identifier_changes')}`,
          ),
        ).toEqual([{ old_value: null }]);
      });

      it('takes the new code purpose and the new reason a session ends', async () => {
        await ensureUser(USER);
        await query(sql`
        insert into ${table('otp_challenges')}
          (id, user_id, identifier_kind, identifier_value, purpose, channel,
           code_hash, created_at, expires_at, attempts)
        values ('018f0000-0000-7000-8000-00000000b0c1', ${USER}, 'phone',
                ${PHONE}, 'identifier_change', 'sms', 'hash', now(),
                now() + interval '10 minutes', 0)`);
        expect(
          await query(sql`select purpose from ${table('otp_challenges')}`),
        ).toEqual([{ purpose: 'identifier_change' }]);
      });
    });

    describe('a whole change, on PostgreSQL', () => {
      let clock: FixedClock;
      let otpCodec: ReturnType<typeof createTestOtpCodec>;
      let notices: ReturnType<typeof createRecordingIdentifierChangeNotices>;
      let accounts: Accounts;
      let changes: IdentifierChanges;
      let recovery: Recovery;
      let userId: string;
      let signIn: (identifier: string) => Promise<string>;

      const lastCode = (): string =>
        otpCodec.issued[otpCodec.issued.length - 1] as string;

      const cancelToken = (): string => {
        const notice = notices.sent.find((item) => item.kind === 'made');
        return notice?.kind === 'made' ? notice.cancelToken : '';
      };

      const failureCode = async (
        action: () => Promise<unknown>,
      ): Promise<string> => {
        try {
          await action();
        } catch (error) {
          return isDomainError(error) ? error.code : String(error);
        }
        return 'nothing was thrown';
      };

      beforeEach(async () => {
        clock = new FixedClock(new Date());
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
          identifierChanges: changeRepository,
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
        accounts = createAccounts({ ...shared, authenticators: null });
        const sessions = createSessions({
          strongFactors: createFixedStrongFactors(),
          ...shared,
          tokenCodec,
          pendingSignIns: new PgPendingSignInRepository(schema.tables),
          authenticators: null,
        });
        notices = createRecordingIdentifierChangeNotices();
        changes = createIdentifierChanges({
          ...shared,
          changes: changeRepository,
          tokenCodec,
          notices,
          alerts: createRecordingSecurityAlerts(),
        });
        recovery = createRecovery({
          ...shared,
          recoveries: new PgRecoveryRepository(schema.tables),
          authenticators: authenticatorRepository,
          backupCodes,
          passkeys: new PgPasskeyRepository(schema.tables),
          tokenCodec,
          ownership: createFakeBusinessOwnership(),
          notices: createRecordingRecoveryNotices(),
          alerts: createRecordingSecurityAlerts(),
        });
        ({ userId } = await accounts.signUp({
          name: 'Ada Example',
          phone: PHONE,
          password: PASSWORD,
        }));
        await accounts.verifyCode({ identifier: PHONE, code: lastCode() });
        // A strong factor, so that a recovery could be started at all.
        const prepared = await authenticators.prepare({ userId });
        await authenticators.check({
          userId,
          code: totp.codeAt(prepared.secret, clock.now()),
        });
        await authenticators.turnOn({ userId });
        signIn = async (identifier) =>
          tokensOf(
            await sessions.signInWithPassword({
              identifier,
              password: PASSWORD,
            }),
          ).sessionId;
      });

      const change = async (identifier: string) => {
        await changes.requestIdentifierCode({ userId, identifier });
        return changes.changeIdentifier({
          userId,
          identifier,
          code: lastCode(),
        });
      };

      const phoneOf = async () =>
        query<{ value: string; verified: boolean }>(sql`
        select value, verified_at is not null as verified
        from ${table('user_identifiers')} where user_id = ${userId}`);

      it('changes, holds the old number, keeps the new one from recovering, and is cancelled from the old one', async () => {
        const sessionId = await signIn(PHONE);
        const view = await change(NEW_PHONE);
        expect(await phoneOf()).toEqual([{ value: NEW_PHONE, verified: true }]);
        expect(cancelToken()).toMatch(/^hkx_[A-Za-z0-9_-]{43}$/);
        expect(
          await query(sql`
          select kind, old_value, new_value, status, cancel_token_hash
          from ${table('identifier_changes')} where id = ${view.changeId}`),
        ).toEqual([
          {
            kind: 'phone',
            old_value: PHONE,
            new_value: NEW_PHONE,
            status: 'made',
            // A hash, not the token.
            cancel_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
        ]);

        // Nobody else can sign up with the old number meanwhile.
        expect(
          await failureCode(() =>
            accounts.signUp({
              name: 'Eve Example',
              phone: PHONE,
              password: PASSWORD,
            }),
          ),
        ).toBe(IDENTITY_ERRORS.IDENTIFIER_TAKEN);

        // The new number cannot start a recovery yet.
        await recovery.requestRecoveryCode({ identifier: NEW_PHONE });
        expect(
          await failureCode(() =>
            recovery.startRecovery({ identifier: NEW_PHONE, code: lastCode() }),
          ),
        ).toBe(IDENTITY_ERRORS.RECOVERY_IDENTIFIER_NEW);

        clock.advance(DAY_MS);
        await changes.cancelIdentifierChangeByLink({ token: cancelToken() });
        expect(await phoneOf()).toEqual([{ value: PHONE, verified: true }]);
        expect(
          await query(sql`
          select revoke_reason from ${table('sessions')}
          where id = ${sessionId}`),
        ).toEqual([{ revoke_reason: 'identifier_change_cancelled' }]);
        expect(
          await query(sql`
          select status from ${table('identifier_changes')}
          where id = ${view.changeId}`),
        ).toEqual([{ status: 'cancelled' }]);
        await expect(signIn(PHONE)).resolves.toEqual(expect.any(String));
      });

      it('takes two changes made at once one after the other: one is made, the other is too soon', async () => {
        await changes.requestIdentifierCode({ userId, identifier: NEW_PHONE });
        const first = lastCode();
        await changes.requestIdentifierCode({
          userId,
          identifier: THIRD_PHONE,
        });
        const second = lastCode();
        const outcomes = await Promise.allSettled([
          changes.changeIdentifier({
            userId,
            identifier: NEW_PHONE,
            code: first,
          }),
          changes.changeIdentifier({
            userId,
            identifier: THIRD_PHONE,
            code: second,
          }),
        ]);
        expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const refused = outcomes.find(
          (outcome) => outcome.status === 'rejected',
        );
        expect(
          refused?.status === 'rejected' &&
            isDomainError(refused.reason) &&
            refused.reason.code,
        ).toBe(IDENTITY_ERRORS.IDENTIFIER_CHANGE_TOO_SOON);
        expect(
          await query(
            sql`select count(*)::int as n from ${table('identifier_changes')}`,
          ),
        ).toEqual([{ n: 1 }]);
        expect(await phoneOf()).toHaveLength(1);
      });

      it('takes two taps on the cancel link one after the other', async () => {
        await change(NEW_PHONE);
        const outcomes = await Promise.allSettled([
          changes.cancelIdentifierChangeByLink({ token: cancelToken() }),
          changes.cancelIdentifierChangeByLink({ token: cancelToken() }),
        ]);
        expect(outcomes.map((outcome) => outcome.status)).toEqual([
          'fulfilled',
          'fulfilled',
        ]);
        expect(await phoneOf()).toEqual([{ value: PHONE, verified: true }]);
        expect(notices.sent.map((item) => item.kind)).toEqual([
          'made',
          'cancelled',
        ]);
      });
    });
  },
);
