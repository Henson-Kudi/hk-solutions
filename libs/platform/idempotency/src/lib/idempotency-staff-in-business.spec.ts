import {
  createDatabase,
  requireTenantTransaction,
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
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 1.4, ADR 0124).
 *
 * Written before the implementation, and merged while it did not exist:
 * each test that needs it is marked it.failing. They are the contract. If
 * one looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * A member of HK's staff acting on a business (a grant, a move to new
 * prices) works inside that business's context, so the request runs in
 * one tenant transaction. Their Idempotency-Keys stay theirs even there:
 * never shared with the business's members, nor with other staff. They
 * need a real PostgreSQL.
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

const ADA: IdempotencyCaller = { kind: 'staff', id: nextId() };
const BEA: IdempotencyCaller = { kind: 'staff', id: nextId() };
const BUSINESS: TenantContext = { tenantId: nextId(), businessId: nextId() };

describeWithPostgres(
  'the keys of HK staff inside a business (ADR 0124)',
  () => {
    let schema: TestSchema<ReturnType<typeof define>>;
    let database: Database;
    let idempotency: Idempotency;

    /** The same key and the same request every time. */
    const call: IdempotentCall = {
      key: 'key-1',
      operation: 'POST /thing',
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

    /** Inside the business, as `caller`, or as one of its members. */
    const inBusiness = (caller: IdempotencyCaller | null, note: string) => {
      const made = handlerFor(note);
      const execute = () => idempotency.execute(call, made.handler);
      return {
        ...made,
        run: () =>
          runWithTenantContext(BUSINESS, () =>
            caller ? runWithIdempotencyCaller(caller, execute) : execute(),
          ),
      };
    };

    beforeAll(async () => {
      schema = await createTestSchema({
        adminUrl: adminUrl as string,
        prefix: 'idemstaffbiz',
        define,
      });
      database = createDatabase({
        url: schema.appUrl,
        name: 'platform-idempotency-staff-in-business-spec',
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
      'keeps a staff member’s key apart from the same key of the business’s members',
      async () => {
        await inBusiness(null, 'member').run();
        const staff = inBusiness(ADA, 'staff');
        expect((await staff.run()).replayed).toBe(false);
        expect(staff.state.runs).toBe(1);
      },
    );

    it.failing(
      'keeps two staff members apart in the same business',
      async () => {
        await inBusiness(ADA, 'for Ada').run();
        const bea = inBusiness(BEA, 'for Bea');
        const answer = await bea.run();
        expect(answer.replayed).toBe(false);
        expect(answer.response.body).toEqual({ note: 'for Bea' });
      },
    );

    it('answers the same staff member again from the store', async () => {
      await inBusiness(ADA, 'first').run();
      const again = inBusiness(ADA, 'second');
      const replay = await again.run();
      expect(replay.replayed).toBe(true);
      expect(replay.response.body).toEqual({ note: 'first' });
      expect(again.state.runs).toBe(0);
    });

    it('still runs the handler in the business’s tenant transaction', async () => {
      // What a staff route on a business needs: the use case joins this
      // transaction, and its change and the key commit together.
      let sameTenantTransaction = false;
      await runWithTenantContext(BUSINESS, () =>
        runWithIdempotencyCaller(ADA, () =>
          idempotency.execute(call, async (transaction) => {
            sameTenantTransaction = requireTenantTransaction() === transaction;
            return { status: 204, body: null };
          }),
        ),
      );
      expect(sameTenantTransaction).toBe(true);
    });

    it('keeps a business’s members sharing its keys, as before', async () => {
      await inBusiness(null, 'first').run();
      const second = inBusiness(null, 'second');
      expect((await second.run()).replayed).toBe(true);
      expect(second.state.runs).toBe(0);
    });
  },
);
