import type { Core } from '@hk/core/assembly';
import { requireTenantContext } from '@hk/platform/db';
import {
  CurrentPrincipal,
  Public,
  RequirePermission,
  RequireScope,
  type Principal,
} from '@hk/platform/internal-auth';
import {
  HealthController,
  Idempotent,
  IdempotencyExempt,
  MetricsController,
  findImplicitInjections,
  findUncoveredRoutes,
} from '@hk/platform/nest';
import { postgresTestUrl } from '@hk/platform/testing';
import { DomainError, createUuidV7Generator } from '@hk/platform/universal';
import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import {
  PROBE_SCOPE,
  firstMigration,
  startTestServer,
  type TestServer,
} from '../testing/test-server';
import { CORE, CORE_CONTROLLERS } from './app.module';

/**
 * Core's server as it is served, on a real PostgreSQL: the frame every
 * route of core will sit in. Needs HK_TEST_DATABASE_URL.
 *
 * Core has no route of its own yet, so the tests bring one controller of
 * theirs. What is tested is the frame around it: who gets in, that a write
 * runs once, how an error is answered, and when the server says it is
 * ready. How each of those works in detail is tested in the platform libs.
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

let calls = 0;

@Controller('probe')
class ProbeController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get('open')
  @Public()
  open(): { open: boolean } {
    return { open: true };
  }

  /** No decorator at all: what a route is when nobody thought about it. */
  @Get('plain')
  plain(@CurrentPrincipal() principal: Principal): { kind: string } {
    return { kind: principal.kind };
  }

  @Get('for-people')
  @RequirePermission('accounts:view')
  forPeople(): { tenantId: string; businessId: string; userId?: string } {
    const { tenantId, businessId, userId } = requireTenantContext();
    return { tenantId, businessId, ...(userId ? { userId } : {}) };
  }

  @Get('for-services')
  @RequireScope(PROBE_SCOPE)
  forServices(): { services: string[] } {
    return { services: Object.keys(this.core).sort() };
  }

  @Post('undeclared')
  undeclared(): { calls: number } {
    calls += 1;
    return { calls };
  }

  @Post('once')
  @Idempotent()
  @RequirePermission('accounts:view')
  once(@Body() body: { note?: string }): { calls: number; note: string } {
    calls += 1;
    return { calls, note: body.note ?? '' };
  }

  @Post('exempt')
  @IdempotencyExempt('changes nothing')
  @RequireScope(PROBE_SCOPE)
  exempt(): { calls: number } {
    calls += 1;
    return { calls };
  }

  @Get('conflict')
  @Public()
  conflict(): never {
    throw new DomainError('PROBE_ALREADY_DONE', 'It is already done.', {
      kind: 'conflict',
      details: { status: 'DONE' },
    });
  }

  @Get('crash')
  @Public()
  crash(): never {
    // Invented. It must never reach a caller.
    throw new Error('connect failed for postgres://core:hunter2@db/hk');
  }
}

const newId = createUuidV7Generator();

describeWithPostgres("core's server", () => {
  let server: TestServer;
  const person = {
    userId: newId(),
    tenantId: newId(),
    businessId: newId(),
    sessionId: newId(),
  };

  const asPerson = (permissions: string[] = ['accounts:view']) =>
    server.gateway.userToken({ audience: 'core', ...person, permissions });
  const asSales = (scopes: string[] = [PROBE_SCOPE]) =>
    server.sales.serviceToken({ audience: 'core', scopes });
  const http = () => request(server.app.getHttpServer());

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string, {
      controllers: [ProbeController],
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  }, 60_000);

  beforeEach(() => {
    calls = 0;
    server.memory.clear();
  });

  describe('who gets in', () => {
    it('lets nobody in without a token, on a route that says nothing about it', async () => {
      const refused = await http().get('/probe/plain');

      expect(refused.status).toBe(401);
      expect(refused.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(refused.body).toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
      });
    });

    it('lets a person in with a token the gateway signed', async () => {
      const answered = await http()
        .get('/probe/plain')
        .set('Authorization', `Bearer ${await asPerson()}`);

      expect(answered.status).toBe(200);
      expect(answered.body).toEqual({ kind: 'user' });
    });

    it('lets nobody in with a token signed by a key it was not given', async () => {
      const refused = await http()
        .get('/probe/plain')
        .set(
          'Authorization',
          `Bearer ${await server.impostor.userToken({
            audience: 'core',
            ...person,
            permissions: ['accounts:view'],
          })}`,
        );

      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      // Why is in the log, never in the answer: on a line that carries the
      // request's id, so the two can be put together.
      expect(server.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'internal token rejected',
            requestId: refused.headers['x-request-id'],
          }),
        ]),
      );
    });

    it('lets nobody in with a token made for another service', async () => {
      const refused = await http()
        .get('/probe/plain')
        .set(
          'Authorization',
          `Bearer ${await server.gateway.userToken({
            audience: 'sales',
            ...person,
            permissions: ['accounts:view'],
          })}`,
        );

      expect(refused.status).toBe(401);
    });

    it("runs a person's request as their business", async () => {
      const answered = await http()
        .get('/probe/for-people')
        .set('Authorization', `Bearer ${await asPerson()}`);

      expect(answered.status).toBe(200);
      // The tenant context: whose business, not which session.
      expect(answered.body).toEqual({
        userId: person.userId,
        tenantId: person.tenantId,
        businessId: person.businessId,
      });
    });

    it('refuses a person who lacks the permission, and a service on a route for people', async () => {
      const without = await http()
        .get('/probe/for-people')
        .set('Authorization', `Bearer ${await asPerson(['catalog:view'])}`);
      const service = await http()
        .get('/probe/for-people')
        .set('Authorization', `Bearer ${await asSales()}`);

      expect(without.status).toBe(403);
      expect(service.status).toBe(403);
    });

    it('lets a service in with a scope it may ask for, and hands the route the services of core', async () => {
      const answered = await http()
        .get('/probe/for-services')
        .set('Authorization', `Bearer ${await asSales()}`);

      expect(answered.status).toBe(200);
      expect(answered.body.services).toEqual(
        expect.arrayContaining(['accounts', 'ledger', 'onboarding']),
      );
    });

    it('refuses a service that asks for a scope it was not allowed, and a person on a route for services', async () => {
      const wider = await http()
        .get('/probe/for-services')
        .set(
          'Authorization',
          `Bearer ${await asSales([PROBE_SCOPE, 'ledger:post'])}`,
        );
      const personThere = await http()
        .get('/probe/for-services')
        .set('Authorization', `Bearer ${await asPerson()}`);

      expect(wider.status).toBe(401);
      expect(personThere.status).toBe(403);
    });

    it('opens only what is marked open', async () => {
      expect((await http().get('/probe/open')).status).toBe(200);
    });
  });

  describe('a write', () => {
    const once = async (key: string | undefined, note: string) => {
      const call = http()
        .post('/probe/once')
        .set('Authorization', `Bearer ${await asPerson()}`)
        .send({ note });
      return key === undefined ? call : call.set('Idempotency-Key', key);
    };

    it('does not run when its route says nothing about being repeated', async () => {
      const refused = await http()
        .post('/probe/undeclared')
        .set('Authorization', `Bearer ${await asSales()}`);

      expect(refused.status).toBe(500);
      expect(calls).toBe(0);
      expect(server.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            err: expect.objectContaining({ code: 'IDEMPOTENCY_NOT_DECLARED' }),
          }),
        ]),
      );
    });

    it('needs a key', async () => {
      const refused = await once(undefined, 'first');

      expect(refused.status).toBe(400);
      expect(calls).toBe(0);
    });

    it('runs once for a key, and answers a repeat with what it answered first', async () => {
      const key = `spec-${newId()}`;

      const first = await once(key, 'first');
      const again = await once(key, 'first');

      expect(first.status).toBe(201);
      expect(first.body).toEqual({ calls: 1, note: 'first' });
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(calls).toBe(1);

      // In core's own table, under the business the token named.
      const stored = await server.schema.admin.query(
        `select scope, operation, status from ${server.schema.name}.idempotency_keys where key = $1`,
        [key],
      );
      expect(stored.rows).toEqual([
        {
          scope: `${person.tenantId}:${person.businessId}`,
          operation: 'POST /probe/once',
          status: 'COMPLETED',
        },
      ]);
    });

    it('refuses the same key for another request', async () => {
      const key = `spec-${newId()}`;
      await once(key, 'first');

      const other = await once(key, 'second');

      expect(other.status).toBe(422);
      expect(calls).toBe(1);
    });

    it('runs every time on a route that says why it needs no key', async () => {
      const token = await asSales();

      await http()
        .post('/probe/exempt')
        .set('Authorization', `Bearer ${token}`);
      const second = await http()
        .post('/probe/exempt')
        .set('Authorization', `Bearer ${token}`);

      expect(second.status).toBe(201);
      expect(second.body).toEqual({ calls: 2 });
    });
  });

  describe('an error', () => {
    it('of the business is answered with its code and what kind it is', async () => {
      const answered = await http().get('/probe/conflict');

      expect(answered.status).toBe(409);
      expect(answered.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(answered.body).toMatchObject({
        status: 409,
        code: 'PROBE_ALREADY_DONE',
        requestId: answered.headers['x-request-id'],
      });
    });

    it('nobody expected is answered with nothing of what went wrong', async () => {
      const answered = await http().get('/probe/crash');

      expect(answered.status).toBe(500);
      expect(JSON.stringify(answered.body)).not.toContain('hunter2');
      expect(JSON.stringify(answered.body)).not.toContain('postgres');
      // It is in the log, for us.
      expect(server.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ level: 'error', status: 500 }),
        ]),
      );
    });

    it('for a path that is not there is a 404, token or not', async () => {
      const answered = await http().get('/nothing/here');

      expect(answered.status).toBe(404);
      expect(answered.body).toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('health and metrics', () => {
    it('are open: the probes and the scraper carry no token', async () => {
      const live = await http().get('/health/live');
      const ready = await http().get('/health/ready');
      const metrics = await http().get('/metrics');

      expect(live.status).toBe(200);
      expect(ready.status).toBe(200);
      expect(ready.body).toMatchObject({
        status: 'ok',
        checks: {
          postgres: { status: 'ok' },
          migrations: { status: 'ok' },
        },
      });
      expect(metrics.status).toBe(200);
      expect(metrics.text).toContain('http_server');
    });

    it('are the only routes of core that are', () => {
      // Everything Nest serves here, apart from the test's own controller.
      const served = [...server.app.get(ModulesContainer).values()]
        .flatMap((module) => [...module.controllers.values()])
        .map((wrapper) => wrapper.metatype)
        .filter((controller) => controller !== ProbeController);

      expect(new Set(served)).toEqual(
        new Set([HealthController, MetricsController, ...CORE_CONTROLLERS]),
      );
    });
  });

  describe('the frame itself', () => {
    it('has a decision about repeats on every write route of core', () => {
      expect(findUncoveredRoutes(CORE_CONTROLLERS)).toEqual([]);
    });

    it('would catch a write route with none', () => {
      expect(findUncoveredRoutes([ProbeController])).toEqual([
        expect.objectContaining({
          controller: 'ProbeController',
          handler: 'undeclared',
        }),
      ]);
    });

    it('has Nest inject nothing by its type alone', () => {
      // The servers are built without the types Nest would need for that
      // (ADR 0065). The test's own controller is held to the same.
      expect(findImplicitInjections(server.app)).toEqual([]);
    });
  });
});

describeWithPostgres("core's server and its schema", () => {
  it('is not ready while the schema is older than its code, and says only that', async () => {
    const behind = await startTestServer(adminUrl as string, {
      applied: (schema) => [firstMigration(schema)],
      built: (schema) => [
        firstMigration(schema),
        {
          name: '0002_second',
          sql: `create table ${schema}.spec_second (id int)`,
        },
      ],
    });
    try {
      const http = request(behind.app.getHttpServer());

      const ready = await http.get('/health/ready');
      const live = await http.get('/health/live');

      expect(ready.status).toBe(503);
      expect(ready.body).toMatchObject({
        status: 'error',
        checks: {
          postgres: { status: 'ok' },
          migrations: { status: 'failed' },
        },
      });
      // Still alive: restarting it would not help, the migrator would.
      expect(live.status).toBe(200);
      expect(behind.memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            level: 'warn',
            message: 'health check failed',
            check: 'migrations',
            err: expect.objectContaining({
              code: 'MIGRATIONS_PENDING',
              details: { pending: '1', next: '0002_second' },
            }),
          }),
        ]),
      );
      // It did not apply the migration itself.
      const made = await behind.schema.admin.query(
        'select to_regclass($1) as found',
        [`${behind.schema.name}.spec_second`],
      );
      expect(made.rows[0].found).toBe(null);
    } finally {
      await behind.stop();
    }
  }, 120_000);

  it('is ready on a schema that is ahead of its code: an older release still runs', async () => {
    const ahead = await startTestServer(adminUrl as string, {
      applied: (schema) => [
        firstMigration(schema),
        {
          name: '0002_second',
          sql: `create table ${schema}.spec_second (id int)`,
        },
      ],
      built: (schema) => [firstMigration(schema)],
    });
    try {
      const ready = await request(ahead.app.getHttpServer()).get(
        '/health/ready',
      );

      expect(ready.status).toBe(200);
    } finally {
      await ahead.stop();
    }
  }, 120_000);

  it('is not ready, and still alive, when it cannot reach its database', async () => {
    const lost = await startTestServer(adminUrl as string, {
      settings: (settings) => {
        // Port 1 is never a PostgreSQL.
        const url = new URL(settings.databaseUrl);
        url.port = '1';
        return { ...settings, databaseUrl: url.toString() };
      },
    });
    try {
      const http = request(lost.app.getHttpServer());

      const ready = await http.get('/health/ready');
      const live = await http.get('/health/live');

      expect(ready.status).toBe(503);
      expect(ready.body.checks.postgres.status).not.toBe('ok');
      expect(live.status).toBe(200);
      expect(JSON.stringify(ready.body)).not.toContain(
        new URL(lost.schema.appUrl).password,
      );
    } finally {
      await lost.stop();
    }
  }, 120_000);

  it('closes its database when it is stopped', async () => {
    const stopping = await startTestServer(adminUrl as string);
    const connections = async (): Promise<number> =>
      Number(
        (
          await stopping.schema.admin.query(
            "select count(*) as n from pg_stat_activity where usename = $1 and application_name = 'core'",
            [`${stopping.schema.name}_app`],
          )
        ).rows[0].n,
      );
    try {
      await request(stopping.app.getHttpServer()).get('/health/ready');
      expect(await connections()).toBeGreaterThan(0);

      await stopping.app.close();

      // The pool says it is closed when it has asked its connections to end.
      // PostgreSQL lists them a few milliseconds more. One that core left
      // open would still be there after five seconds.
      const deadline = Date.now() + 5_000;
      while ((await connections()) > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(await connections()).toBe(0);
    } finally {
      await stopping.schema.drop();
    }
  }, 120_000);
});
