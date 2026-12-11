import {
  createDatabase,
  isInTransaction,
  runWithTenantContext,
  withSystemTransaction,
  withTenantTransaction,
  type Database,
} from '@hk/platform/db';
import {
  FINGERPRINT_KEY_MIN_BYTES,
  createIdempotency,
  createRequestFingerprint,
  idempotencyKeysTable,
} from '@hk/platform/idempotency';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { DomainError, createUuidV7Generator } from '@hk/platform/universal';
import {
  Body,
  Controller,
  HttpCode,
  Post,
  type INestApplication,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { text, uuid, type PgSchema } from 'drizzle-orm/pg-core';
import request from 'supertest';
import {
  IdempotencyExempt,
  IdempotencyInterceptor,
  Idempotent,
  findUncoveredRoutes,
} from './idempotent';
import { LoggerModule } from './logger.module';
import { setupHttpApp } from './setup-http-app';
import { IDEMPOTENCY } from './tokens';

/** Made up for the tests (ADR 0089): no secret, only its length matters. */
const FINGERPRINT = createRequestFingerprint(
  new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(7),
);

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH: `@Idempotent({ transactions: 'own' })`
 * over HTTP (decided by Henson on 2026-12-04; found in ADR 0065).
 *
 * A handler marked so opens its own transactions, as core's use cases do:
 * several, of both kinds, one after the other. Under plain `@Idempotent()`
 * it cannot run, because that puts one transaction around it.
 *
 * These were written and reviewed before the implementation, and merged
 * while it did not exist (each marked it.failing where the behaviour is
 * new). They are the contract. If one looks wrong, stop and raise it. Do
 * not edit it to make code pass.
 *
 * The HTTP tests need a real PostgreSQL (see HK_TEST_DATABASE_URL).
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
  /** Stands in for what a use case writes. */
  effects: schema.table('effects', {
    id: uuid('id').primaryKey(),
    note: text('note').notNull(),
  }),
});

const nextId = createUuidV7Generator();

/** The business a test request is made as, sent in a header the test app reads. */
const BUSINESS_HEADER = 'x-spec-business';
const TENANT = nextId();
const BUSINESS = nextId();

/** Shared with the controller, which Nest constructs. Reset before each test. */
const state: {
  schema?: TestSchema<ReturnType<typeof define>>;
  database?: Database;
  runs: number;
  /** What another connection could see while the handler was still running. */
  seenWhileRunning: string[];
  openAtStart?: boolean;
  failAfterWork: boolean;
} = { runs: 0, seenWhileRunning: [], failAfterWork: false };

const committed = async (): Promise<string[]> => {
  const schema = state.schema as TestSchema<ReturnType<typeof define>>;
  const result = await schema.admin.query<{ note: string }>(
    `select note from ${schema.name}.effects order by id`,
  );
  return result.rows.map((row) => row.note);
};

/**
 * A use case as core has them: a look at something that belongs to no
 * business, then a write for the business, each in a transaction of its
 * own. It is safe to run twice: the second time it finds its work done.
 */
const startSubscription = async (): Promise<{ started: boolean }> => {
  const schema = state.schema as TestSchema<ReturnType<typeof define>>;
  const database = state.database as Database;
  const { effects } = schema.tables;

  const done = await withSystemTransaction(database, (transaction) =>
    transaction.select().from(effects),
  );
  if (done.some((row) => row.note === 'subscription')) {
    return { started: false };
  }
  await withTenantTransaction(database, async (transaction) => {
    await transaction
      .insert(effects)
      .values({ id: nextId(), note: 'subscription' });
  });
  return { started: true };
};

@Controller('subscriptions')
class SubscriptionsController {
  @Post()
  @Idempotent({ transactions: 'own' })
  async start(@Body() body: { cycle: string }) {
    state.runs += 1;
    state.openAtStart = isInTransaction();
    const { started } = await startSubscription();
    state.seenWhileRunning = await committed();
    if (state.failAfterWork) {
      state.failAfterWork = false;
      throw new DomainError('BILLING_STEP_FAILED', 'A later step failed.', {
        kind: 'conflict',
      });
    }
    return { started, cycle: body.cycle };
  }

  /** The same use case under plain @Idempotent(): what this option is for. */
  @Post('in-one-transaction')
  @Idempotent()
  async startInOne(@Body() body: { cycle: string }) {
    state.runs += 1;
    const { started } = await startSubscription();
    return { started, cycle: body.cycle };
  }

  @Post('quick')
  @HttpCode(202)
  @Idempotent({ transactions: 'own' })
  async quick() {
    state.runs += 1;
    return { accepted: true };
  }
}

describeWithPostgres("@Idempotent({ transactions: 'own' }) over HTTP", () => {
  let schema: TestSchema<ReturnType<typeof define>>;
  let database: Database;
  let app: INestApplication;
  let memory: MemoryLogger;

  const http = () => request(app.getHttpServer());

  const start = (
    key: string | undefined,
    body: object = { cycle: 'monthly' },
    path = '/subscriptions',
  ) => {
    const call = http().post(path).set(BUSINESS_HEADER, BUSINESS).send(body);
    return key === undefined ? call : call.set('Idempotency-Key', key);
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'idemownhttp',
      define,
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'platform-nest-idempotent-own-spec',
      maxConnections: 5,
    });
    state.schema = schema;
    state.database = database;
    memory = createMemoryLogger();

    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.register(memory.logger)],
      controllers: [SubscriptionsController],
      providers: [
        {
          provide: IDEMPOTENCY,
          useValue: createIdempotency({
            database,
            table: schema.tables.keys,
            fingerprint: FINGERPRINT,
          }),
        },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupHttpApp(app, { logger: memory.logger });
    // What internalAuth() does for a person's token: the request runs as
    // their business.
    app.use(
      (
        incoming: { headers: Record<string, string | undefined> },
        _response: unknown,
        next: () => void,
      ) => {
        const businessId = incoming.headers[BUSINESS_HEADER];
        if (businessId === undefined) {
          next();
          return;
        }
        runWithTenantContext({ tenantId: TENANT, businessId }, next);
      },
    );
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('idempotency_keys', 'effects');
    state.runs = 0;
    state.seenWhileRunning = [];
    state.openAtStart = undefined;
    state.failAfterWork = false;
    memory.clear();
  });

  describe('why it is needed', () => {
    it('plain @Idempotent() cannot run a use case that opens both kinds of transaction', async () => {
      // This is how things are today, and stays so.
      const refused = await start(
        'key-1',
        { cycle: 'monthly' },
        '/subscriptions/in-one-transaction',
      );

      expect(refused.status).toBe(500);
      expect(await committed()).toEqual([]);
      expect(memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            err: expect.objectContaining({ code: 'TRANSACTION_KIND_MISMATCH' }),
          }),
        ]),
      );
    });

    it('runs that use case, and answers normally', async () => {
      const answered = await start('key-1');

      expect(answered.status).toBe(201);
      expect(answered.body).toEqual({ started: true, cycle: 'monthly' });
      expect(answered.headers['idempotent-replayed']).toBeUndefined();
      expect(state.runs).toBe(1);
      expect(await committed()).toEqual(['subscription']);
    });

    it('opens no transaction around the handler: what it commits is there before it returns', async () => {
      await start('key-1');

      expect(state.openAtStart).toBe(false);
      expect(state.seenWhileRunning).toEqual(['subscription']);
    });
  });

  describe('a key', () => {
    it('is still needed: 400 without one, and the handler does not run', async () => {
      const refused = await start(undefined);

      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_MISSING' });
      expect(state.runs).toBe(0);
    });

    it('replays the stored response with Idempotent-Replayed: true, and does not run the handler again', async () => {
      const first = await start('key-1');
      const again = await start('key-1');

      expect(first.status).toBe(201);
      expect(again.status).toBe(201);
      // What was answered first, not what the use case would say now.
      expect(again.body).toEqual({ started: true, cycle: 'monthly' });
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(state.runs).toBe(1);
    });

    it('is refused for a different request: 422', async () => {
      await start('key-1', { cycle: 'monthly' });

      const other = await start('key-1', { cycle: 'yearly' });

      expect(other.status).toBe(422);
      expect(other.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
      expect(state.runs).toBe(1);
    });

    it('belongs to the business of the request, as with plain @Idempotent()', async () => {
      await start('key-1');

      const stored = await schema.admin.query(
        `select scope, operation, status, response_status from ${schema.name}.idempotency_keys`,
      );
      expect(stored.rows).toEqual([
        {
          scope: `${TENANT}:${BUSINESS}`,
          operation: 'POST /subscriptions',
          status: 'COMPLETED',
          response_status: 201,
        },
      ]);
    });

    it('replays the status code of a handler with its own', async () => {
      // No use case behind this route, so it already works as it will.
      const first = await http()
        .post('/subscriptions/quick')
        .set('Idempotency-Key', 'key-1');
      const again = await http()
        .post('/subscriptions/quick')
        .set('Idempotency-Key', 'key-1');

      expect(first.status).toBe(202);
      expect(again.status).toBe(202);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(state.runs).toBe(1);
    });
  });

  describe('a handler that fails', () => {
    it('answers with its own error, keeps what it had committed, and lets the key retry at once', async () => {
      state.failAfterWork = true;

      const failed = await start('key-1');

      expect(failed.status).toBe(409);
      expect(failed.body).toMatchObject({ code: 'BILLING_STEP_FAILED' });
      // The difference from plain @Idempotent(), where it would be undone.
      expect(await committed()).toEqual(['subscription']);
      const stored = await schema.admin.query(
        `select key from ${schema.name}.idempotency_keys`,
      );
      expect(stored.rows).toEqual([]);

      // The retry runs the use case again, which finds its work done.
      const retry = await start('key-1');
      expect(retry.status).toBe(201);
      expect(retry.body).toEqual({ started: false, cycle: 'monthly' });
      expect(retry.headers['idempotent-replayed']).toBeUndefined();
      expect(state.runs).toBe(2);
      expect(await committed()).toEqual(['subscription']);
    });
  });
});

describe("findUncoveredRoutes and @Idempotent({ transactions: 'own' })", () => {
  class Declared {
    @Post('one')
    @Idempotent({ transactions: 'one' })
    one(): void {
      return undefined;
    }

    @Post('own')
    @Idempotent({ transactions: 'own' })
    own(): void {
      return undefined;
    }
  }

  class Both {
    @Post()
    @Idempotent({ transactions: 'own' })
    @IdempotencyExempt('deduplicated elsewhere')
    both(): void {
      return undefined;
    }
  }

  it('counts either form as a decision', () => {
    expect(findUncoveredRoutes([Declared])).toEqual([]);
  });

  it('still refuses a handler that is both idempotent and exempt', () => {
    expect(findUncoveredRoutes([Both])).toEqual([
      expect.objectContaining({ controller: 'Both', handler: 'both' }),
    ]);
  });

  it('finds nothing wrong with the controller used in the HTTP tests', () => {
    expect(findUncoveredRoutes([SubscriptionsController])).toEqual([]);
  });
});
