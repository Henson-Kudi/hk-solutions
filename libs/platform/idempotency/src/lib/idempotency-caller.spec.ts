import {
  createDatabase,
  runWithTenantContext,
  type Database,
  type TenantContext,
  type Transaction,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import { text, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import {
  currentIdempotencyCaller,
  runWithIdempotencyCaller,
  type IdempotencyCaller,
} from './caller-context';
import {
  createIdempotency,
  idempotencyKeysTable,
  type Idempotency,
  type IdempotentCall,
  type IdempotentResponse,
} from './idempotency';
import {
  FINGERPRINT_KEY_MIN_BYTES,
  createRequestFingerprint,
} from './request-fingerprint';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 1.4, ADR 0123).
 *
 * Written before the implementation, and merged while it did not exist:
 * each test that needs it is marked it.failing. They are the contract. If
 * one looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * Outside a business, an Idempotency-Key is the caller's: two people, or a
 * person and a member of staff, never share one, and never get each
 * other's stored answer. A business's keys stay the business's. They need
 * a real PostgreSQL.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

/** Made up for the tests (ADR 0089): no secret, only its length matters. */
const FINGERPRINT = createRequestFingerprint(
  new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(7),
);

const define = (schema: PgSchema) => ({
  keys: idempotencyKeysTable(schema),
  effects: schema.table('effects', {
    id: uuid('id').primaryKey(),
    note: text('note').notNull(),
  }),
});

const nextId = createUuidV7Generator();

/** One id for both, so only the kind tells them apart. */
const SAME_ID = nextId();
const ADA: IdempotencyCaller = { kind: 'person', id: nextId() };
const BEA: IdempotencyCaller = { kind: 'person', id: nextId() };
const PERSON: IdempotencyCaller = { kind: 'person', id: SAME_ID };
const STAFF: IdempotencyCaller = { kind: 'staff', id: SAME_ID };
const BUSINESS: TenantContext = { tenantId: nextId(), businessId: nextId() };

describe('the caller of a request (ADR 0123)', () => {
  it.failing('is known inside runWithIdempotencyCaller', () => {
    expect(
      runWithIdempotencyCaller(ADA, () => currentIdempotencyCaller()),
    ).toEqual(ADA);
  });

  it('is unknown outside it', () => {
    expect(currentIdempotencyCaller()).toBeUndefined();
  });
});

describeWithPostgres('idempotency keys outside a business (ADR 0123)', () => {
  let schema: TestSchema<ReturnType<typeof define>>;
  let database: Database;
  let idempotency: Idempotency;

  /** The same key and the same request every time. */
  const call: IdempotentCall = {
    key: 'key-1',
    operation: 'POST /me/thing',
    request: { params: {}, query: {}, body: { name: 'Same' } },
  };

  /** A handler that records its runs and makes one change. */
  const handlerFor = (note: string) => {
    const state = { runs: 0 };
    const handler = async (
      transaction: Transaction,
    ): Promise<IdempotentResponse> => {
      state.runs += 1;
      await transaction
        .insert(schema.tables.effects)
        .values({ id: nextId(), note });
      return { status: 201, body: { note } };
    };
    return { state, handler };
  };

  const as = (caller: IdempotencyCaller, note: string) => {
    const made = handlerFor(note);
    return {
      ...made,
      run: () =>
        runWithIdempotencyCaller(caller, () =>
          idempotency.execute(call, made.handler),
        ),
    };
  };

  const effects = async (): Promise<string[]> => {
    const result = await schema.admin.query<{ note: string }>(
      `select note from ${schema.name}.effects order by id`,
    );
    return result.rows.map((row) => row.note);
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'idemcaller',
      define,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-idempotency-caller-spec',
      maxConnections: 3,
    });
    idempotency = createIdempotency({
      database,
      table: schema.tables.keys,
      fingerprint: FINGERPRINT,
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
    'runs the handler for each of two people who send the same key and request',
    async () => {
      const ada = as(ADA, 'for Ada');
      const bea = as(BEA, 'for Bea');
      expect((await ada.run()).replayed).toBe(false);
      const forBea = await bea.run();
      expect(forBea.replayed).toBe(false);
      expect(forBea.response.body).toEqual({ note: 'for Bea' });
      expect(bea.state.runs).toBe(1);
      expect(await effects()).toEqual(['for Ada', 'for Bea']);
    },
  );

  it.failing(
    'keeps a person and a member of staff apart, even with the same id',
    async () => {
      await as(PERSON, 'person').run();
      const staff = as(STAFF, 'staff');
      expect((await staff.run()).replayed).toBe(false);
      expect(staff.state.runs).toBe(1);
    },
  );

  it.failing(
    'keeps a person’s key apart from the same key sent before sign-in',
    async () => {
      const before = handlerFor('before sign-in');
      await idempotency.execute(call, before.handler);
      const ada = as(ADA, 'for Ada');
      expect((await ada.run()).replayed).toBe(false);
      expect(ada.state.runs).toBe(1);
    },
  );

  it('answers the same person again from the store', async () => {
    await as(ADA, 'first').run();
    const again = as(ADA, 'second');
    const replay = await again.run();
    expect(replay.replayed).toBe(true);
    expect(replay.response.body).toEqual({ note: 'first' });
    expect(again.state.runs).toBe(0);
  });

  it('keeps a business’s keys the business’s, whoever of it sends them', async () => {
    // Inside a business the tenant context decides, as before: two of its
    // members share its keys, so a retry from another device replays.
    const first = handlerFor('first');
    await runWithTenantContext(BUSINESS, () =>
      runWithIdempotencyCaller(ADA, () =>
        idempotency.execute(call, first.handler),
      ),
    );
    const second = handlerFor('second');
    const replay = await runWithTenantContext(BUSINESS, () =>
      runWithIdempotencyCaller(BEA, () =>
        idempotency.execute(call, second.handler),
      ),
    );
    expect(replay.replayed).toBe(true);
    expect(second.state.runs).toBe(0);
  });
});
