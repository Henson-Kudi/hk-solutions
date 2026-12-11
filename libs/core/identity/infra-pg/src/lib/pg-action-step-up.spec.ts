import { actionStepUpStorageConformance } from '@hk/core/identity/application';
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
import { sql } from 'drizzle-orm';
import {
  PgStepUpLockoutRepository,
  PgStepUpStartRepository,
} from './pg-action-step-up';
import { identityTables, type IdentityTables } from './schema';

// Every id, hash and key in this file is invented.

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('step-ups on PostgreSQL (ADR 0086)', () => {
  let schema: TestSchema<IdentityTables>;
  let database: Database;
  let starts: PgStepUpStartRepository;
  let lockouts: PgStepUpLockoutRepository;

  const within = <T>(action: () => Promise<T>): Promise<T> =>
    withSystemTransaction(database, action);

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

  const query = (statement: ReturnType<typeof sql>): Promise<unknown> =>
    within(() => requireSystemTransaction().execute(statement));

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
      prefix: 'stepups',
      define: (pgSchema) => identityTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'step-ups-spec',
      maxConnections: 8,
    });
    starts = new PgStepUpStartRepository(schema.tables);
    lockouts = new PgStepUpLockoutRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // Starts and lockouts go with their users.
    await query(sql`delete from ${table('users')}`);
  });

  describe('storage conformance', () => {
    for (const testCase of actionStepUpStorageConformance) {
      it(testCase.name, () =>
        testCase.run({ starts, lockouts, within, ensureUser }),
      );
    }
  });

  describe('the table', () => {
    const USER = '018f0000-0000-7000-8000-0000000000e1';
    const insert = (
      factor: string,
      challenge: string | null,
      code: string | null,
    ) =>
      query(sql`
        insert into ${table('step_up_starts')}
          (id, user_id, session_id, action, service, request_hash,
           idempotency_key, factor, passkey_challenge, code_hash, answers,
           created_at, expires_at)
        values (gen_random_uuid(), ${USER}, gen_random_uuid(),
                'core.passkeys.remove', 'core', 'hash', 'key-1', ${factor},
                ${challenge}, ${code}, 0, now(), now())`);

    it.each([
      ['a passkey start with no challenge', 'passkey', null, null],
      ['a passkey start that holds a code', 'passkey', 'Y2hhbGxlbmdl', 'hash'],
      ['a code start with no code', 'code', null, null],
      [
        'a code start that holds a challenge',
        'password_and_code',
        'Y2hhbGxlbmdl',
        'hash',
      ],
      ['a factor nobody knows', 'sms_only', null, 'hash'],
      [
        'an authenticator start that holds a code',
        'authenticator',
        null,
        'hash',
      ],
      [
        'an authenticator start that holds a challenge',
        'authenticator',
        'Y2hhbGxlbmdl',
        null,
      ],
    ])('refuses %s', async (_label, factor, challenge, code) => {
      await ensureUser(USER);
      expect(await refusal(() => insert(factor, challenge, code))).toMatch(
        /violates check constraint "step_up_starts_(proof|factor)"/,
      );
    });

    it('takes a start that holds what its factor needs', async () => {
      await ensureUser(USER);
      await insert('passkey', 'Y2hhbGxlbmdl', null);
      await insert('code', null, 'hash');
      await insert('password_and_code', null, 'hash');
      await insert('authenticator', null, null);
    });
  });

  it('counts answers to one start one after the other, however many arrive together', async () => {
    const USER = '018f0000-0000-7000-8000-0000000000e2';
    const ID = '018f0000-0000-7000-8000-0000000000f2';
    await ensureUser(USER);
    await within(() =>
      starts.create({
        id: ID,
        userId: USER,
        sessionId: '018f0000-0000-7000-8000-0000000000a2',
        businessId: null,
        action: 'core.passkeys.remove',
        service: 'core',
        requestHash: 'ab'.repeat(32),
        idempotencyKey: 'key-1',
        factor: 'code',
        passkeyChallenge: null,
        codeHash: 'cd'.repeat(32),
        answers: 0,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }),
    );
    // Each reads the count and writes it plus one, as verify does. Without
    // the row lock, some would read the same count and an answer be lost.
    await Promise.all(
      Array.from({ length: 6 }, () =>
        within(async () => {
          const found = await starts.find(ID);
          await starts.recordAnswer(ID, (found?.answers ?? 0) + 1);
        }),
      ),
    );
    expect((await within(() => starts.find(ID)))?.answers).toBe(6);
  });
});
