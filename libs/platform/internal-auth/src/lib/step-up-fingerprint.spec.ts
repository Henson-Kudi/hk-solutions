import type { RequestFingerprint } from '@hk/platform/idempotency';
import { createMemoryLogger } from '@hk/platform/logger';
import { LoggerModule, setupHttpApp } from '@hk/platform/nest';
import { FixedClock, createUuidV7Generator } from '@hk/platform/universal';
import { Controller, Put, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import {
  InternalAuthGuard,
  RequirePerson,
  RequireStepUp,
  internalAuth,
} from './nest';
import {
  createStepUpSigner,
  createStepUpVerifier,
  type StepUpAction,
  type StepUpGrant,
  type StepUpSigner,
} from './step-up';
import {
  createTokenSigner,
  createTokenVerifier,
  generateEs256KeyPair,
  type TokenSigner,
} from './tokens';

/**
 * The guard checks a step-up token against the service's own keyed
 * fingerprint of the request (ADR 0089), the one core took when it gave the
 * token, and never against a plain hash.
 *
 * Written before the code, each marked it.failing then (PR 155).
 */
const nextId = createUuidV7Generator();
const USER = nextId();
const SESSION = nextId();
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ROUTE = '/me/password';

const ACTIONS: readonly StepUpAction[] = [
  {
    action: 'test.password.change',
    service: 'core',
    method: 'PUT',
    route: ROUTE,
  },
];

@Controller()
class PasswordController {
  @Put('me/password')
  // A route on the person's own account, as /me/password is (ADR 0079).
  @RequirePerson()
  @RequireStepUp('test.password.change')
  change() {
    return { changed: true };
  }
}

const BODY = { newPassword: 'made-up-new-password-1' }; // gitleaks:allow (made up for the tests)
const REQUEST = { params: {}, query: {}, body: BODY };

/** Stands in for a keyed fingerprint: a function of the service's own. */
const serviceFingerprint: RequestFingerprint = (operation, value) =>
  createHash('sha256')
    .update(`test-only-key|${operation}|${JSON.stringify(value)}`)
    .digest('hex');

/** What the guard took before ADR 0089: a plain SHA-256 in canonical JSON. */
const plainSha256 = createHash('sha256')
  .update(
    `{"operation":"PUT ${ROUTE}","request":{"body":{"newPassword":"made-up-new-password-1"},"params":{},"query":{}}}`,
  )
  .digest('hex');

describe('a step-up token, checked with the service fingerprint (ADR 0089)', () => {
  let app: INestApplication;
  let gateway: TokenSigner;
  let core: StepUpSigner;

  const grant = (requestHash: string): StepUpGrant => ({
    stepUpId: SESSION,
    userId: USER,
    sessionId: SESSION,
    businessId: null,
    action: 'test.password.change',
    service: 'core',
    requestHash,
    idempotencyKey: 'k-1',
  });

  const send = async (requestHash: string) => {
    const person = await gateway.personToken({
      audience: 'core',
      userId: USER,
      sessionId: SESSION,
      signedInAt: NOW.toISOString(),
      setupOnly: false,
    });
    return request(app.getHttpServer())
      .put(ROUTE)
      .set('Authorization', `Bearer ${person}`)
      .set('Idempotency-Key', 'k-1')
      .set('Step-Up-Token', (await core.sign(grant(requestHash))).token)
      .send(BODY);
  };

  beforeAll(async () => {
    const clock = new FixedClock(NOW);
    const gatewayKeys = await generateEs256KeyPair('gateway-1');
    const coreKeys = await generateEs256KeyPair('core-step-up-1');
    gateway = createTokenSigner({
      issuer: 'gateway',
      privateJwk: gatewayKeys.privateJwk,
    });
    core = createStepUpSigner({
      issuer: 'core',
      privateJwk: coreKeys.privateJwk,
      clock,
    });
    const memory = createMemoryLogger();
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.register(memory.logger)],
      controllers: [PasswordController],
      providers: [{ provide: APP_GUARD, useClass: InternalAuthGuard }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(
      internalAuth({
        verifier: createTokenVerifier({
          audience: 'core',
          trustedIssuers: { gateway: [gatewayKeys.publicJwk] },
        }),
        logger: memory.logger,
        stepUp: {
          verifier: createStepUpVerifier({
            audience: 'core',
            trustedIssuers: { core: [coreKeys.publicJwk] },
            clock,
          }),
          actions: ACTIONS,
          fingerprint: serviceFingerprint,
        },
      }),
    );
    setupHttpApp(app, { logger: memory.logger });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('runs with a token whose fingerprint the service function made', async () => {
    const answer = await send(serviceFingerprint(`PUT ${ROUTE}`, REQUEST));
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ changed: true });
  });

  it('refuses a token that carries a plain SHA-256 of the request', async () => {
    const answer = await send(plainSha256);
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'STEP_UP_INVALID' });
  });
});
