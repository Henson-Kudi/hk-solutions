import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import {
  HealthController,
  MetricsController,
  findImplicitInjections,
  findUncoveredRoutes,
} from '@hk/platform/nest';
import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { waitFor } from '@hk/platform/testing';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { freePort, startFakeCore, type FakeCore } from '../testing/fake-core';
import { GATEWAY_CONTROLLERS, GatewayAppModule } from './app.module';
import { setupGatewayApp } from './create-app';
import { createGatewayParts, type GatewayParts } from './gateway-parts';
import { ROUTES } from './tokens';

/**
 * The gateway as it is served, with a stand-in for core: the frame its
 * routes will sit in. It needs no database.
 *
 * The parts are made by createGatewayParts and installed by
 * setupGatewayApp, the same two functions the server uses.
 */
describe("the gateway's server", () => {
  let core: FakeCore;
  let app: INestApplication;
  let parts: GatewayParts;
  let memory: MemoryLogger;

  const http = () => request(app.getHttpServer());

  const start = async (
    coreUrl: string,
    coreHealthTimeoutMs = 400,
  ): Promise<void> => {
    memory = createMemoryLogger();
    parts = createGatewayParts(
      { serviceUrls: { core: coreUrl }, coreHealthTimeoutMs },
      memory.logger,
    );
    const moduleRef = await Test.createTestingModule({
      imports: [GatewayAppModule.register(parts)],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    setupGatewayApp(app, parts);
    await app.init();
  };

  beforeEach(async () => {
    core = await startFakeCore();
  });

  afterEach(async () => {
    await app?.close();
    await core.stop();
  });

  describe('ready and alive', () => {
    it('is ready when core is', async () => {
      await start(core.url);

      const ready = await http().get('/health/ready');

      expect(ready.status).toBe(200);
      expect(ready.body).toMatchObject({
        status: 'ok',
        checks: { core: { status: 'ok' } },
      });
      // It asked core whether it is ready, not merely whether it is there.
      expect(core.asked).toEqual(['/health/ready']);
    });

    it('is not ready while core is not, and says only that', async () => {
      // As core is while it waits for its migrations.
      core.ready = 503;
      await start(core.url);

      const ready = await http().get('/health/ready');
      const live = await http().get('/health/live');

      expect(ready.status).toBe(503);
      expect(ready.body).toMatchObject({
        status: 'error',
        checks: { core: { status: 'failed' } },
      });
      // Still alive: restarting the gateway would not help.
      expect(live.status).toBe(200);
      expect(memory.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            level: 'warn',
            message: 'health check failed',
            check: 'core',
          }),
        ]),
      );
    });

    it('is ready again as soon as core is', async () => {
      core.ready = 503;
      await start(core.url);
      expect((await http().get('/health/ready')).status).toBe(503);

      core.ready = 200;

      expect((await http().get('/health/ready')).status).toBe(200);
    });

    it('is not ready when core cannot be reached', async () => {
      await start(`http://127.0.0.1:${await freePort()}`);

      const ready = await http().get('/health/ready');

      expect(ready.status).toBe(503);
      expect((await http().get('/health/live')).status).toBe(200);
    });

    it('does not wait for a core that does not answer', async () => {
      core.ready = () =>
        new Promise((resolve) => {
          // Not to keep the test run alive once the test is over.
          setTimeout(() => resolve(200), 5_000).unref();
        });
      await start(core.url, 200);
      const before = Date.now();

      const ready = await http().get('/health/ready');

      expect(ready.status).toBe(503);
      expect(Date.now() - before).toBeLessThan(2_000);
      // It gave up on the request itself, and did not leave it hanging.
      expect(ready.body.checks.core.status).toBe('failed');
      await waitFor(() => core.dropped === 1, 2_000);
    });

    it('serves metrics', async () => {
      await start(core.url);
      await http().get('/health/live');

      const metrics = await http().get('/metrics');

      expect(metrics.status).toBe(200);
      expect(metrics.text).toContain('http_server');
    });
  });

  describe('everything else', () => {
    it('is a 404 as problem details: nothing is forwarded yet', async () => {
      await start(core.url);

      for (const path of ['/v1/sales/invoices', '/v1', '/', '/internal/x']) {
        const answered = await http().get(path);

        expect(answered.status).toBe(404);
        expect(answered.headers['content-type']).toContain(
          'application/problem+json',
        );
        expect(answered.body).toMatchObject({ code: 'NOT_FOUND' });
        expect(answered.headers['x-request-id']).toBeDefined();
      }
      // And core was asked nothing.
      expect(core.asked).toEqual([]);
    });
  });

  describe('the frame itself', () => {
    beforeEach(async () => {
      await start(core.url);
    });

    it('holds the table of routes, with every product in it', () => {
      const routes = app.get(ROUTES);

      expect(routes).toBe(parts.routes);
      expect(parts.routes.match('/v1/sales/invoices')?.route).toMatchObject({
        service: 'sales',
        product: 'sales',
      });
      expect(parts.routes.match('/v1/payroll/runs')?.route.product).toBe(
        'payroll',
      );
    });

    it('serves health and metrics, and the controllers on its own list, and no other', () => {
      const served = [...app.get(ModulesContainer).values()]
        .flatMap((module) => [...module.controllers.values()])
        .map((wrapper) => wrapper.metatype);

      expect(new Set(served)).toEqual(
        new Set([HealthController, MetricsController, ...GATEWAY_CONTROLLERS]),
      );
    });

    it('has a decision about repeats on every write route of its own', () => {
      expect(findUncoveredRoutes(GATEWAY_CONTROLLERS)).toEqual([]);
    });

    it('has Nest inject nothing by its type alone', () => {
      expect(findImplicitInjections(app)).toEqual([]);
    });
  });

  it('refuses to be made without knowing where core is', () => {
    expect(() =>
      createGatewayParts(
        {
          serviceUrls: { sales: 'http://sales:3000' },
          coreHealthTimeoutMs: 400,
        },
        createMemoryLogger().logger,
      ),
    ).toThrow(/where core is/);
  });
});
