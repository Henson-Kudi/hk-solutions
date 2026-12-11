import { authenticatorStorageConformance } from '@hk/core/identity/application';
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
  PgAuthenticatorRepository,
  PgBackupCodeRepository,
} from './pg-authenticators';
import { identityTables, type IdentityTables } from './schema';

// Every id, hash and sealed value in this file is invented.

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('authenticators on PostgreSQL (ADR 0087)', () => {
  let schema: TestSchema<IdentityTables>;
  let database: Database;
  let authenticators: PgAuthenticatorRepository;
  let backupCodes: PgBackupCodeRepository;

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
      prefix: 'authenticators',
      define: (pgSchema) => identityTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'authenticators-spec',
      maxConnections: 8,
    });
    authenticators = new PgAuthenticatorRepository(schema.tables);
    backupCodes = new PgBackupCodeRepository(schema.tables);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // Authenticators and codes go with their users.
    await query(sql`delete from ${table('users')}`);
  });

  describe('storage conformance', () => {
    for (const testCase of authenticatorStorageConformance) {
      it(testCase.name, () =>
        testCase.run({ authenticators, backupCodes, within, ensureUser }),
      );
    }
  });

  describe('the tables', () => {
    const USER = '018f0000-0000-7000-8000-0000000000f1';

    const insertAuthenticator = (
      status: string,
      confirmed: boolean,
      expires: boolean,
      checks = 0,
    ) =>
      query(sql`
        insert into ${table('authenticators')}
          (user_id, status, secret_ciphertext, secret_key_id, checks,
           created_at, confirmed_at, expires_at)
        values (${USER}, ${status}, 'c2VhbGVk', 'k1', ${checks}, now(),
                ${confirmed ? sql`now()` : sql`null`},
                ${expires ? sql`now()` : sql`null`})`);

    it.each([
      ['a pending one with no time to expire', 'pending', false, false, 0],
      ['a pending one already turned on', 'pending', true, true, 0],
      ['an active one never turned on', 'active', false, false, 0],
      ['an active one still waiting to expire', 'active', true, true, 0],
      ['a status nobody knows', 'paused', false, true, 0],
      ['a negative count of wrong codes', 'pending', false, true, -1],
    ])(
      'refuses an authenticator: %s',
      async (_label, status, confirmed, expires, checks) => {
        await ensureUser(USER);
        expect(
          await refusal(() =>
            insertAuthenticator(status, confirmed, expires, checks),
          ),
        ).toMatch(/violates check constraint "authenticators_/);
      },
    );

    it('refuses a backup code of an unknown set, or used before it worked', async () => {
      await ensureUser(USER);
      const insertCode = (set: string, used: boolean) =>
        query(sql`
          insert into ${table('backup_codes')}
            (user_id, code_set, code_hash, created_at, used_at)
          values (${USER}, ${set}, 'hash', now(),
                  ${used ? sql`now()` : sql`null`})`);
      expect(await refusal(() => insertCode('spare', false))).toMatch(
        /violates check constraint "backup_codes_set"/,
      );
      expect(await refusal(() => insertCode('pending', true))).toMatch(
        /violates check constraint "backup_codes_used"/,
      );
    });
  });

  it('uses one backup code once, however many requests send it together', async () => {
    const USER = '018f0000-0000-7000-8000-0000000000f2';
    await ensureUser(USER);
    await within(() =>
      backupCodes.prepare(USER, ['hash-1', 'hash-2'], '2026-12-11T10:00:00Z'),
    );
    await within(() => backupCodes.activate(USER));
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        within(() => backupCodes.use(USER, 'hash-1', '2026-12-11T10:01:00Z')),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await within(() => backupCodes.left(USER))).toBe(1);
  });

  it('judges codes from the app one after the other, holding the row until the transaction ends', async () => {
    const USER = '018f0000-0000-7000-8000-0000000000f3';
    await ensureUser(USER);
    await within(() =>
      authenticators.save({
        userId: USER,
        status: 'active',
        secret: { ciphertext: 'c2VhbGVk', keyId: 'k1' },
        checkedAt: '2026-12-11T10:00:00.000Z',
        checks: 0,
        lastStep: 100,
        createdAt: '2026-12-11T10:00:00.000Z',
        confirmedAt: '2026-12-11T10:00:00.000Z',
        expiresAt: null,
      }),
    );
    // Six requests with the code for step 101: each reads, judges and
    // writes as the use case does. Only the first may take it.
    const taken = await Promise.all(
      Array.from({ length: 6 }, () =>
        within(async () => {
          const found = await authenticators.find(USER);
          if (!found || (found.lastStep ?? -1) >= 101) return false;
          await new Promise((resolve) => setTimeout(resolve, 20));
          await authenticators.save({ ...found, lastStep: 101 });
          return true;
        }),
      ),
    );
    expect(taken.filter(Boolean)).toHaveLength(1);
  });
});
