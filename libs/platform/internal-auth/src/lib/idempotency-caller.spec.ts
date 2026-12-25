import { currentIdempotencyCaller } from '@hk/platform/idempotency';
import { createMemoryLogger } from '@hk/platform/logger';
import { setupHttpApp } from '@hk/platform/nest';
import { createUuidV7Generator } from '@hk/platform/universal';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { internalAuth } from './nest';
import { createServiceScopeRegistry } from './principal';
import {
  createTokenSigner,
  createTokenVerifier,
  generateEs256KeyPair,
  type TokenSigner,
} from './tokens';

/**
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 1.4, ADR 0123).
 *
 * Written before the implementation, and merged while it did not exist:
 * each test that needs it is marked it.failing. They are the contract. If
 * one looks wrong, stop and raise it. Do not edit it to make the code pass.
 *
 * The middleware tells idempotency who is asking when the request is in no
 * business: a person or a member of staff. For a business's member the
 * tenant context decides, and a service or nobody has no caller.
 */
const nextId = createUuidV7Generator();
const USER = nextId();
const STAFF = nextId();

/** No guard: only what the middleware leaves behind is looked at. */
@Controller('caller')
class CallerController {
  @Get()
  caller() {
    return { caller: currentIdempotencyCaller() ?? null };
  }
}

describe('the caller the middleware sets for idempotency (ADR 0123)', () => {
  let app: INestApplication;
  let gateway: TokenSigner;
  let adminGateway: TokenSigner;
  let sales: TokenSigner;

  const callerWith = async (token?: Promise<string>) => {
    const sent = request(app.getHttpServer()).get('/caller');
    const answer = await (token
      ? sent.set('Authorization', `Bearer ${await token}`)
      : sent);
    expect(answer.status).toBe(200);
    return answer.body.caller;
  };

  beforeAll(async () => {
    const gatewayKeys = await generateEs256KeyPair('gateway-1');
    const adminKeys = await generateEs256KeyPair('admin-gateway-1');
    const salesKeys = await generateEs256KeyPair('sales-1');
    gateway = createTokenSigner({
      issuer: 'gateway',
      privateJwk: gatewayKeys.privateJwk,
    });
    adminGateway = createTokenSigner({
      issuer: 'admin-gateway',
      privateJwk: adminKeys.privateJwk,
    });
    sales = createTokenSigner({
      issuer: 'sales',
      privateJwk: salesKeys.privateJwk,
    });
    const verifier = createTokenVerifier({
      audience: 'core',
      trustedIssuers: {
        gateway: [gatewayKeys.publicJwk],
        'admin-gateway': [adminKeys.publicJwk],
        sales: [salesKeys.publicJwk],
      },
      scopes: createServiceScopeRegistry({ sales: ['contacts:read'] }),
    });
    const memory = createMemoryLogger();
    const moduleRef = await Test.createTestingModule({
      controllers: [CallerController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(internalAuth({ verifier, logger: memory.logger }));
    setupHttpApp(app, { logger: memory.logger });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.failing('is the person, for a person token', async () => {
    expect(
      await callerWith(
        gateway.personToken({
          audience: 'core',
          userId: USER,
          sessionId: nextId(),
          signedInAt: '2026-12-26T09:00:00.000Z',
          setupOnly: false,
        }),
      ),
    ).toEqual({ kind: 'person', id: USER });
  });

  it.failing('is the staff member, for a staff token', async () => {
    expect(
      await callerWith(
        adminGateway.staffToken({
          audience: 'core',
          staffId: STAFF,
          sessionId: nextId(),
          permissions: ['platform:staff.view'],
        }),
      ),
    ).toEqual({ kind: 'staff', id: STAFF });
  });

  it('is nobody for a business’s member: the business decides', async () => {
    expect(
      await callerWith(
        gateway.userToken({
          audience: 'core',
          userId: USER,
          tenantId: nextId(),
          businessId: nextId(),
          sessionId: nextId(),
          permissions: [],
        }),
      ),
    ).toBeNull();
  });

  it('is nobody for a service, or for no token', async () => {
    expect(
      await callerWith(
        sales.serviceToken({ audience: 'core', scopes: ['contacts:read'] }),
      ),
    ).toBeNull();
    expect(await callerWith()).toBeNull();
  });
});
