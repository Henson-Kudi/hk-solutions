import {
  createDatabase,
  isInTransaction,
  requireTenantContext,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
  type TenantContext,
} from '@hk/platform/db';
import { AppError } from '@hk/platform/errors';
import {
  createTestSchema,
  deferred,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock, createUuidV7Generator } from '@hk/platform/universal';
import { eq } from 'drizzle-orm';
import { text, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import {
  IDEMPOTENCY_ERRORS,
  createIdempotency,
  idempotencyKeysTable,
  type Idempotency,
  type IdempotentCall,
  type IdempotentResponse,
} from './idempotency';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH: a handler that opens its own
 * transactions (decided by Henson on 2026-12-04; found in ADR 0065).
 *
 * `execute` runs a handler inside the one transaction that records its key.
 * Core's use cases open several transactions, of both kinds, one after the
 * other, so they cannot run there. `executeWithOwnTransactions` claims the
 * key, lets the handler open what it needs, and stores the response after.
 *
 * These were written and reviewed before the implementation, and merged
 * while it did not exist (each marked it.failing). They are the contract.
 * If one looks wrong, stop and raise it. Do not edit it to make code pass.
 *
 * They need a real PostgreSQL (see HK_TEST_DATABASE_URL in the README).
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

const define = (schema: PgSchema) => ({
  keys: idempotencyKeysTable(schema),
  /** Stands in for what a use case writes, such as a subscription. */
  effects: schema.table('effects', {
    id: uuid('id').primaryKey(),
    note: text('note').notNull(),
  }),
});

const nextId = createUuidV7Generator();

const TENANT = nextId();
const BUSINESS_A: TenantContext = { tenantId: TENANT, businessId: nextId() };
const BUSINESS_B: TenantContext = { tenantId: TENANT, businessId: nextId() };

const LEASE_MS = 30_000;

/** The AppError a call fails with, or a description of what happened instead. */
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

/** Long enough for a request that has started to have claimed its key. */
const claimed = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 150));

describeWithPostgres(
  'idempotency for a handler that opens its own transactions',
  () => {
    let schema: TestSchema<ReturnType<typeof define>>;
    let database: Database;
    let clock: FixedClock;
    let idempotency: Idempotency;

    const call = (
      key: string | undefined,
      request: unknown = { products: ['sales'], cycle: 'monthly' },
      operation = 'POST /subscriptions',
    ): IdempotentCall => ({ key, operation, request });

    /** What is committed in the effects table, read behind the code's back. */
    const effects = async (): Promise<string[]> => {
      const result = await schema.admin.query<{ note: string }>(
        `select note from ${schema.name}.effects order by id`,
      );
      return result.rows.map((row) => row.note);
    };

    /** The rows of the key table, read behind the code's back. */
    const keys = async (): Promise<
      { key: string; scope: string; status: string; response_body: unknown }[]
    > =>
      (
        await schema.admin.query(
          `select key, scope, status, response_body from ${schema.name}.idempotency_keys order by key, scope`,
        )
      ).rows;

    /** Writes one effect in a transaction of its own, which commits. */
    const commitEffect = (note: string): Promise<void> =>
      withSystemTransaction(database, async (transaction) => {
        await transaction
          .insert(schema.tables.effects)
          .values({ id: nextId(), note });
      });

    /**
     * A use case as core has them. It opens its own transactions, and it is
     * safe to run twice: the second time it finds its work done and says so.
     */
    const subscribe = (note = 'subscription') => {
      const state = { runs: 0 };
      const handler = async (): Promise<IdempotentResponse> => {
        state.runs += 1;
        const existing = await withSystemTransaction(
          database,
          async (transaction) =>
            transaction
              .select()
              .from(schema.tables.effects)
              .where(eq(schema.tables.effects.note, note)),
        );
        if (existing.length > 0) {
          return { status: 200, body: { note, started: false } };
        }
        await commitEffect(note);
        return { status: 201, body: { note, started: true } };
      };
      return { state, handler };
    };

    beforeAll(async () => {
      schema = await createTestSchema({
        adminUrl: adminUrl as string,
        prefix: 'idemown',
        define,
      });
      database = createDatabase({
        url: schema.appUrl,
        name: 'platform-idempotency-own-spec',
        maxConnections: 5,
      });
    }, 60_000);

    afterAll(async () => {
      await database?.close();
      await schema?.drop();
    });

    beforeEach(async () => {
      await schema.truncate('idempotency_keys', 'effects');
      clock = new FixedClock('2026-12-04T10:00:00.000Z');
      idempotency = createIdempotency({
        database,
        table: schema.tables.keys,
        clock,
        leaseMs: LEASE_MS,
      });
    });

    describe('why it is needed', () => {
      it('execute, with its one transaction, cannot run a handler that opens the other kind', async () => {
        // This is how things are today, and stays so: a person's request is in
        // a tenant transaction, and a system one cannot be opened inside it.
        let reached = false;
        const refused = runWithTenantContext(BUSINESS_A, () =>
          idempotency.execute(call('key-1'), async () => {
            await withSystemTransaction(database, async () => {
              reached = true;
            });
            return { status: 201, body: null };
          }),
        );

        await expect(refused).rejects.toMatchObject({
          code: 'TRANSACTION_KIND_MISMATCH',
        });
        expect(reached).toBe(false);
        expect(await keys()).toEqual([]);
      });

      it.failing(
        'runs a handler that opens a system transaction, then a tenant one',
        async () => {
          const result = await runWithTenantContext(BUSINESS_A, () =>
            idempotency.executeWithOwnTransactions(call('key-1'), async () => {
              await commitEffect('read the price book');
              await withTenantTransaction(database, async (transaction) => {
                await transaction
                  .insert(schema.tables.effects)
                  .values({ id: nextId(), note: 'saved the subscription' });
              });
              return { status: 201, body: { started: true } };
            }),
          );

          expect(result).toEqual({
            response: { status: 201, body: { started: true } },
            replayed: false,
          });
          expect(await effects()).toEqual([
            'read the price book',
            'saved the subscription',
          ]);
        },
      );

      it.failing(
        'opens no transaction around the handler: what the handler commits is there before it returns',
        async () => {
          let openAtStart: boolean | undefined;
          let seenFromOutside: string[] = [];

          await idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              openAtStart = isInTransaction();
              await commitEffect('committed by the handler');
              // Another connection sees it already.
              seenFromOutside = await effects();
              return { status: 201, body: null };
            },
          );

          expect(openAtStart).toBe(false);
          expect(seenFromOutside).toEqual(['committed by the handler']);
        },
      );
    });

    describe('missing or malformed key', () => {
      it.failing(
        'answers 400 without a key, and does not run the handler',
        async () => {
          const { state, handler } = subscribe();

          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(call(undefined), handler),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_MISSING, status: 400 });
          expect(state.runs).toBe(0);
          expect(await effects()).toEqual([]);
        },
      );

      it.failing(
        'answers 400 for a key that is not one, and does not run the handler',
        async () => {
          const { state, handler } = subscribe();

          for (const key of [
            '',
            '   ',
            'k'.repeat(256),
            'key\nbreak',
            'clé-1',
          ]) {
            expect(
              await failureOf(
                idempotency.executeWithOwnTransactions(call(key), handler),
              ),
            ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_INVALID, status: 400 });
          }
          expect(state.runs).toBe(0);
        },
      );
    });

    describe('first use and replay', () => {
      it.failing(
        'runs the handler once, returns its response, and stores it',
        async () => {
          const { state, handler } = subscribe();

          const result = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          expect(result).toEqual({
            response: {
              status: 201,
              body: { note: 'subscription', started: true },
            },
            replayed: false,
          });
          expect(state.runs).toBe(1);
          expect(await effects()).toEqual(['subscription']);
          expect(await keys()).toEqual([
            {
              key: 'key-1',
              scope: 'public',
              status: 'COMPLETED',
              response_body: { note: 'subscription', started: true },
            },
          ]);
        },
      );

      it.failing(
        'replays the stored response and does not run the handler again',
        async () => {
          const { state, handler } = subscribe();

          const first = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          const second = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          const third = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          // Not what the handler would say the second time ("started: false").
          expect(second).toEqual({ response: first.response, replayed: true });
          expect(third).toEqual({ response: first.response, replayed: true });
          expect(state.runs).toBe(1);
        },
      );

      it.failing(
        'still replays after the lease time has long passed',
        async () => {
          const { state, handler } = subscribe();
          const first = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          clock.advance(LEASE_MS * 10);
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          expect(replay).toEqual({ response: first.response, replayed: true });
          expect(state.runs).toBe(1);
        },
      );

      it.failing(
        'replays to execute what it stored, and what execute stored: a key is one key',
        async () => {
          const { state, handler } = subscribe();
          const first = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          let ran = false;

          const throughExecute = await idempotency.execute(
            call('key-1'),
            async () => {
              ran = true;
              return { status: 500, body: null };
            },
          );
          await idempotency.execute(call('key-2'), async () => ({
            status: 201,
            body: { by: 'execute' },
          }));
          const fromExecute = await idempotency.executeWithOwnTransactions(
            call('key-2'),
            handler,
          );

          expect(throughExecute).toEqual({
            response: first.response,
            replayed: true,
          });
          expect(ran).toBe(false);
          expect(fromExecute).toEqual({
            response: { status: 201, body: { by: 'execute' } },
            replayed: true,
          });
          expect(state.runs).toBe(1);
        },
      );

      it.failing(
        'stores the response as it is after a round trip through JSON',
        async () => {
          const first = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => ({
              status: 201,
              body: {
                at: new Date('2026-12-04T10:00:00.000Z'),
                gone: undefined,
              },
            }),
          );
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => ({ status: 500, body: null }),
          );

          // The first answer and its replay are the same, byte for byte.
          expect(first.response.body).toEqual({
            at: '2026-12-04T10:00:00.000Z',
          });
          expect(replay.response).toEqual(first.response);
        },
      );
    });

    describe('a request still in flight', () => {
      it.failing(
        'answers 409 to a second request with the same key, then replays',
        async () => {
          const gate = deferred();
          let runs = 0;
          const first = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              runs += 1;
              await commitEffect('first');
              await gate.promise;
              return { status: 201, body: { attempt: 'first' } };
            },
          );
          // Its outcome is looked at below, where it is awaited.
          first.catch(() => undefined);
          await claimed();

          const second = subscribe('second');
          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(
                call('key-1'),
                second.handler,
              ),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.IN_FLIGHT, status: 409 });
          expect(second.state.runs).toBe(0);

          gate.resolve();
          expect((await first).response.body).toEqual({ attempt: 'first' });
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            second.handler,
          );
          expect(replay).toEqual({
            response: { status: 201, body: { attempt: 'first' } },
            replayed: true,
          });
          expect(runs).toBe(1);
          expect(await effects()).toEqual(['first']);
        },
      );

      it.failing(
        'lets exactly one of several simultaneous first requests run',
        async () => {
          let runs = 0;
          const handler = async (): Promise<IdempotentResponse> => {
            runs += 1;
            await commitEffect('subscription');
            await new Promise((resolve) => setTimeout(resolve, 200));
            return { status: 201, body: { ok: true } };
          };

          const outcomes = await Promise.allSettled([
            idempotency.executeWithOwnTransactions(call('key-1'), handler),
            idempotency.executeWithOwnTransactions(call('key-1'), handler),
            idempotency.executeWithOwnTransactions(call('key-1'), handler),
          ]);

          const succeeded = outcomes.filter(
            (outcome) => outcome.status === 'fulfilled',
          );
          const rejected = outcomes.filter(
            (outcome) => outcome.status === 'rejected',
          );
          expect(succeeded).toHaveLength(1);
          expect(rejected).toHaveLength(2);
          for (const outcome of rejected) {
            expect((outcome as PromiseRejectedResult).reason).toMatchObject({
              code: IDEMPOTENCY_ERRORS.IN_FLIGHT,
              status: 409,
            });
          }
          expect(runs).toBe(1);
          expect(await effects()).toEqual(['subscription']);
        },
      );
    });

    describe('a key reused for something else', () => {
      it.failing(
        'answers 422 when the request differs, and keeps the first result',
        async () => {
          const first = subscribe('first');
          await idempotency.executeWithOwnTransactions(
            call('key-1', { products: ['sales'] }),
            first.handler,
          );
          const other = subscribe('other');

          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(
                call('key-1', { products: ['inventory'] }),
                other.handler,
              ),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_REUSED, status: 422 });
          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(
                call('key-1', { products: ['sales'] }, 'POST /charges'),
                other.handler,
              ),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_REUSED, status: 422 });
          expect(other.state.runs).toBe(0);
          expect(await effects()).toEqual(['first']);
        },
      );

      it.failing(
        'answers 422, not 409, when a different request arrives while the first is in flight',
        async () => {
          const gate = deferred();
          const first = idempotency.executeWithOwnTransactions(
            call('key-1', { products: ['sales'] }),
            async () => {
              await gate.promise;
              return { status: 201, body: null };
            },
          );
          // Its outcome is looked at below, where it is awaited.
          first.catch(() => undefined);
          await claimed();

          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(
                call('key-1', { products: ['inventory'] }),
                subscribe().handler,
              ),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.KEY_REUSED, status: 422 });

          gate.resolve();
          await first;
        },
      );
    });

    describe('a handler that fails', () => {
      it.failing(
        'gives the caller the handler’s own error, stores nothing, and lets the key retry at once',
        async () => {
          const declined = new Error('the card was declined');
          let runs = 0;

          const failed = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              runs += 1;
              throw declined;
            },
          );

          await expect(failed).rejects.toBe(declined);
          expect(await keys()).toEqual([]);

          // No waiting for the lease: the key is free now.
          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            subscribe().handler,
          );
          expect(retry.replayed).toBe(false);
          expect(runs).toBe(1);
          expect(await effects()).toEqual(['subscription']);
        },
      );

      it.failing(
        'does not undo what the handler had already committed: the retry finds it done',
        async () => {
          // The difference from execute, where everything rolls back. A use
          // case that runs here must be safe to run twice.
          const { state, handler } = subscribe();
          let failAfterWork = true;

          const failed = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              const answer = await handler();
              if (failAfterWork) {
                failAfterWork = false;
                throw new Error('a later step failed');
              }
              return answer;
            },
          );

          await expect(failed).rejects.toThrow('a later step failed');
          expect(await effects()).toEqual(['subscription']);
          expect(await keys()).toEqual([]);

          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          // The use case's own answer to a repeat, stored from now on.
          expect(retry).toEqual({
            response: {
              status: 200,
              body: { note: 'subscription', started: false },
            },
            replayed: false,
          });
          expect(state.runs).toBe(2);
          expect(await effects()).toEqual(['subscription']);
        },
      );

      it.failing(
        'can retry with a corrected request after a failed attempt',
        async () => {
          await expect(
            idempotency.executeWithOwnTransactions(
              call('key-1', { products: [] }),
              async () => {
                throw new Error('no product chosen');
              },
            ),
          ).rejects.toThrow('no product chosen');

          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1', { products: ['sales'] }),
            subscribe().handler,
          );

          expect(retry.replayed).toBe(false);
          expect(retry.response.status).toBe(201);
        },
      );

      it.failing(
        'when the response cannot be stored: the error reaches the caller, the key is free, the work stays',
        async () => {
          const { state, handler } = subscribe();

          const failed = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              await handler();
              // JSON cannot carry this.
              return { status: 201, body: { total: 10n } };
            },
          );

          await expect(failed).rejects.toThrow();
          expect(await effects()).toEqual(['subscription']);
          expect(await keys()).toEqual([]);

          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          expect(retry.response.body).toEqual({
            note: 'subscription',
            started: false,
          });
          expect(state.runs).toBe(2);
        },
      );
    });

    describe('the server stops after the work, before the response is stored', () => {
      /**
       * A request whose handler did its work and then never came back: the
       * process died, or hung. `release` lets it come back after all.
       */
      const stuck = (note: string) => {
        const gate = deferred();
        const inside = deferred();
        const attempt = idempotency.executeWithOwnTransactions(
          call('key-1'),
          async () => {
            await commitEffect(note);
            inside.resolve();
            await gate.promise;
            return { status: 201, body: { attempt: 'first' } };
          },
        );
        // Its failure is looked at by the test, when it wants to.
        attempt.catch(() => undefined);
        return { attempt, inside: inside.promise, release: gate.resolve };
      };

      it.failing(
        'keeps the key taken until the lease ends, then lets a retry run the handler again',
        async () => {
          const first = stuck('subscription');
          await first.inside;
          const { state, handler } = subscribe();

          // Within the lease nobody else may run.
          clock.advance(LEASE_MS - 1);
          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(call('key-1'), handler),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.IN_FLIGHT, status: 409 });
          expect(state.runs).toBe(0);

          // After it, the first attempt is presumed dead. The retry runs the
          // handler, which finds the work done: done once, answered now.
          clock.advance(2);
          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          expect(retry).toEqual({
            response: {
              status: 200,
              body: { note: 'subscription', started: false },
            },
            replayed: false,
          });
          expect(state.runs).toBe(1);
          expect(await effects()).toEqual(['subscription']);

          // And from now on that answer is the one replayed.
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          expect(replay).toEqual({ response: retry.response, replayed: true });
          expect(state.runs).toBe(1);

          first.release();
          await first.attempt.catch(() => undefined);
        },
      );

      it.failing(
        'tells an attempt that was taken over, and comes back after all, that it lost: the stored answer stays the retry’s',
        async () => {
          const first = stuck('subscription');
          await first.inside;
          clock.advance(LEASE_MS + 1);
          const { handler } = subscribe();
          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );

          first.release();

          expect(await failureOf(first.attempt)).toEqual({
            code: IDEMPOTENCY_ERRORS.LEASE_LOST,
            status: 409,
          });
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            handler,
          );
          expect(replay).toEqual({ response: retry.response, replayed: true });
          // Its work is not undone: there is no transaction to roll back.
          expect(await effects()).toEqual(['subscription']);
        },
      );

      it.failing(
        'does not let an attempt that lost its lease complete or release the key its successor holds',
        async () => {
          const first = stuck('subscription');
          await first.inside;
          clock.advance(LEASE_MS + 1);

          // The retry is still running when the first attempt comes back.
          const retryGate = deferred();
          const retry = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              await retryGate.promise;
              return { status: 200, body: { attempt: 'retry' } };
            },
          );
          // Its outcome is looked at below, where it is awaited.
          retry.catch(() => undefined);
          await claimed();

          first.release();
          expect(await failureOf(first.attempt)).toEqual({
            code: IDEMPOTENCY_ERRORS.LEASE_LOST,
            status: 409,
          });

          // The key is still the retry's: taken, and not completed by the loser.
          expect(await keys()).toEqual([
            expect.objectContaining({ key: 'key-1', status: 'IN_PROGRESS' }),
          ]);
          expect(
            await failureOf(
              idempotency.executeWithOwnTransactions(
                call('key-1'),
                subscribe().handler,
              ),
            ),
          ).toEqual({ code: IDEMPOTENCY_ERRORS.IN_FLIGHT, status: 409 });

          retryGate.resolve();
          expect((await retry).response.body).toEqual({ attempt: 'retry' });
          expect(await keys()).toEqual([
            expect.objectContaining({
              key: 'key-1',
              status: 'COMPLETED',
              response_body: { attempt: 'retry' },
            }),
          ]);
        },
      );

      it.failing(
        'does not let an attempt that lost its lease and then fails release the key either',
        async () => {
          const gate = deferred();
          const inside = deferred();
          const first = idempotency.executeWithOwnTransactions(
            call('key-1'),
            async () => {
              inside.resolve();
              await gate.promise;
              throw new Error('failed long after its lease ended');
            },
          );
          first.catch(() => undefined);
          await inside.promise;
          clock.advance(LEASE_MS + 1);
          const retry = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            subscribe().handler,
          );

          gate.resolve();
          await expect(first).rejects.toThrow(
            'failed long after its lease ended',
          );

          // The retry's completed key is untouched.
          const replay = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            subscribe().handler,
          );
          expect(replay).toEqual({ response: retry.response, replayed: true });
        },
      );
    });

    describe('scope', () => {
      it.failing('keeps the same key apart for two businesses', async () => {
        const a = subscribe('for business A');
        const b = subscribe('for business B');

        const forA = await runWithTenantContext(BUSINESS_A, () =>
          idempotency.executeWithOwnTransactions(call('key-1'), a.handler),
        );
        const forB = await runWithTenantContext(BUSINESS_B, () =>
          idempotency.executeWithOwnTransactions(call('key-1'), b.handler),
        );

        expect(forA.replayed).toBe(false);
        expect(forB.replayed).toBe(false);
        expect(await effects()).toEqual(['for business A', 'for business B']);
        expect((await keys()).map((row) => row.scope).sort()).toEqual(
          [
            `${BUSINESS_A.tenantId}:${BUSINESS_A.businessId}`,
            `${BUSINESS_B.tenantId}:${BUSINESS_B.businessId}`,
          ].sort(),
        );
      });

      it.failing(
        'keeps a signed-in key apart from the same key sent before sign-in',
        async () => {
          const signedIn = subscribe('signed in');
          const before = subscribe('before sign-in');

          await runWithTenantContext(BUSINESS_A, () =>
            idempotency.executeWithOwnTransactions(
              call('key-1'),
              signedIn.handler,
            ),
          );
          const publicCall = await idempotency.executeWithOwnTransactions(
            call('key-1'),
            before.handler,
          );

          expect(publicCall.replayed).toBe(false);
          expect(before.state.runs).toBe(1);
        },
      );

      it.failing(
        'runs the handler as the business of the request, so it can open that business’s transactions',
        async () => {
          let seen: TenantContext | undefined;

          await runWithTenantContext(BUSINESS_A, () =>
            idempotency.executeWithOwnTransactions(call('key-1'), async () => {
              seen = requireTenantContext();
              return { status: 204, body: null };
            }),
          );

          expect(seen).toMatchObject(BUSINESS_A);
        },
      );
    });
  },
);
