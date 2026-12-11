import {
  createDatabase,
  type Database,
  type Transaction,
} from '@hk/platform/db';
import { AppError } from '@hk/platform/errors';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import { createHash } from 'node:crypto';
import { text, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import {
  IDEMPOTENCY_ERRORS,
  createIdempotency,
  idempotencyKeysTable,
  type IdempotentCall,
  type IdempotentResponse,
} from './idempotency';
import {
  FINGERPRINT_KEY_MIN_BYTES,
  createRequestFingerprint,
} from './request-fingerprint';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 1.4, ADR 0089).
 *
 * Written and reviewed before the implementation, and merged while it did
 * not exist (each marked it.failing). They are the contract. If one looks
 * wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * What the idempotency table keeps of a request is its keyed fingerprint,
 * never a plain hash of it. They need a real PostgreSQL.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const define = (schema: PgSchema) => ({
  keys: idempotencyKeysTable(schema),
  effects: schema.table('effects', {
    id: uuid('id').primaryKey(),
    note: text('note').notNull(),
  }),
});

const nextId = createUuidV7Generator();

/** Keys made up for the tests: no secret, only their length matters. */
const KEY = new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(7);
const OTHER_KEY = new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(9);

const OPERATION = 'PUT /me/password';
const REQUEST = {
  params: {},
  query: {},
  body: { newPassword: 'made-up-new-password-1' }, // gitleaks:allow (made up for the tests)
};

/** What the table kept before ADR 0089: a plain SHA-256. */
const PLAIN_SHA256 = createHash('sha256')
  .update(
    '{"operation":"PUT /me/password","request":{"body":{"newPassword":"made-up-new-password-1"},"params":{},"query":{}}}',
  )
  .digest('hex');

const failureOf = async (
  action: Promise<unknown>,
): Promise<{ code: string; status: number }> => {
  try {
    await action;
  } catch (error) {
    if (error instanceof AppError) {
      return { code: error.code, status: error.status };
    }
    return { code: `NOT_AN_APP_ERROR: ${String(error)}`, status: 0 };
  }
  return { code: 'DID_NOT_THROW', status: 0 };
};

describeWithPostgres('idempotency with a keyed fingerprint (ADR 0089)', () => {
  let schema: TestSchema<ReturnType<typeof define>>;
  let database: Database;

  const call = (request: unknown = REQUEST, key = 'k-1'): IdempotentCall => ({
    key,
    operation: OPERATION,
    request,
  });

  const serviceWith = (key: Uint8Array) =>
    createIdempotency({
      database,
      table: schema.tables.keys,
      fingerprint: createRequestFingerprint(key),
    });

  /** A handler that counts its runs and makes one change. */
  const change = () => {
    const state = { runs: 0 };
    const handler = async (
      transaction: Transaction,
    ): Promise<IdempotentResponse> => {
      state.runs += 1;
      await transaction
        .insert(schema.tables.effects)
        .values({ id: nextId(), note: 'changed' });
      return { status: 204, body: null };
    };
    return { state, handler };
  };

  const storedHashes = async (): Promise<string[]> => {
    const result = await schema.admin.query<{ request_hash: string }>(
      `select request_hash from ${schema.name}.idempotency_keys`,
    );
    return result.rows.map((row) => row.request_hash);
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'idemfingerprint',
      define,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-idempotency-fingerprint-spec',
      maxConnections: 3,
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('idempotency_keys', 'effects');
  });

  it.failing(
    'keeps the keyed fingerprint of the request, never a plain SHA-256 of it',
    async () => {
      const { handler } = change();
      await serviceWith(KEY).execute(call(), handler);
      const stored = await storedHashes();
      expect(stored).toEqual([
        createRequestFingerprint(KEY)(OPERATION, REQUEST),
      ]);
      expect(stored).not.toContain(PLAIN_SHA256);
    },
  );

  it.failing(
    'replays the same request, and refuses another under the same key',
    async () => {
      const service = serviceWith(KEY);
      const { state, handler } = change();
      await service.execute(call(), handler);
      const again = await service.execute(call(), handler);
      expect(again.replayed).toBe(true);
      expect(
        await failureOf(
          service.execute(
            call({
              ...REQUEST,
              body: { newPassword: 'made-up-new-password-2' },
            }),
            handler,
          ),
        ),
      ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_REUSED, status: 422 });
      expect(state.runs).toBe(1);
    },
  );

  it.failing(
    'refuses a retry under another fingerprint key, and never runs the handler twice',
    async () => {
      // After the key changes, or on a copy given another key: a completed
      // request sent again is refused, not run again.
      const { state, handler } = change();
      await serviceWith(KEY).execute(call(), handler);
      expect(
        await failureOf(serviceWith(OTHER_KEY).execute(call(), handler)),
      ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_REUSED, status: 422 });
      expect(state.runs).toBe(1);
    },
  );
});
