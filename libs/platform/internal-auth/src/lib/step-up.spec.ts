import {
  FINGERPRINT_KEY_MIN_BYTES,
  createRequestFingerprint,
} from '@hk/platform/idempotency';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { Idempotent, LoggerModule, setupHttpApp } from '@hk/platform/nest';
import { FixedClock, createUuidV7Generator } from '@hk/platform/universal';
import {
  Controller,
  Delete,
  Post,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SignJWT, importJWK } from 'jose';
import request from 'supertest';
import {
  AllowSetupOnly,
  CurrentStepUp,
  InternalAuthGuard,
  RequirePermission,
  RequirePerson,
  RequireStaff,
  RequireStepUp,
  internalAuth,
} from './nest';
import { checkStepUpRoutes } from './step-up-routes';
import {
  STEP_UP_TTL_SECONDS,
  StepUpError,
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
  type PrivateJwk,
  type TokenSigner,
} from './tokens';

/**
 * Step-up tokens and the guard's check of them (ADR 0086). A token is for
 * one request: the person, the session, the business, the action, the
 * request's fingerprint and its Idempotency-Key. Every one of them, changed,
 * is a refusal.
 */
const nextId = createUuidV7Generator();
const USER = nextId();
const TENANT = nextId();
const BUSINESS = nextId();
const SESSION = nextId();
const MEMBER = nextId();
const KEY = nextId();
const STEP_UP = nextId();
const NOW = new Date('2026-12-11T10:00:00.000Z');

/** Made up for the tests (ADR 0089): no secret, only its length matters. */
const fingerprint = createRequestFingerprint(
  new Uint8Array(FINGERPRINT_KEY_MIN_BYTES).fill(7),
);

const ROLE_ROUTE = '/things/roles/:memberId';
const KEY_ROUTE = '/me/keys/:keyId';
const STAFF_ROUTE = '/platform/prices';

const ACTIONS: readonly StepUpAction[] = [
  {
    action: 'test.members.change_role',
    service: 'core',
    method: 'POST',
    route: ROLE_ROUTE,
  },
  {
    action: 'test.keys.remove',
    service: 'core',
    method: 'DELETE',
    route: KEY_ROUTE,
  },
  // For HK's staff, who have no step-up yet (ADR 0121).
  {
    action: 'test.platform.publish',
    service: 'core',
    method: 'POST',
    route: STAFF_ROUTE,
  },
  // Registered, but for another route than the one that names it.
  {
    action: 'test.elsewhere',
    service: 'core',
    method: 'POST',
    route: '/somewhere/else',
  },
];

@Controller()
class SensitiveController {
  @Post('things/roles/:memberId')
  @RequirePermission('members:manage')
  @RequireStepUp('test.members.change_role')
  changeRole(@CurrentStepUp() stepUpId: string) {
    return { changed: true, stepUpId };
  }

  @Delete('me/keys/:keyId')
  @RequirePerson()
  @AllowSetupOnly()
  @RequireStepUp('test.keys.remove')
  removeKey(@CurrentStepUp() stepUpId?: string) {
    return { removed: true, stepUpId: stepUpId ?? null };
  }

  @Post('platform/prices')
  @RequireStaff()
  @RequireStepUp('test.platform.publish')
  @Idempotent()
  publish() {
    return { published: true };
  }

  @Post('things/unregistered')
  @RequireStepUp('test.never.registered')
  unregistered() {
    return { ran: true };
  }

  @Post('things/elsewhere')
  @RequireStepUp('test.elsewhere')
  elsewhere() {
    return { ran: true };
  }
}

const BODY = { roleId: nextId() };

/** The grant core gives for changing MEMBER's role to BODY, with key "k-1". */
const roleGrant = (overrides: Partial<StepUpGrant> = {}): StepUpGrant => ({
  stepUpId: STEP_UP,
  userId: USER,
  sessionId: SESSION,
  businessId: BUSINESS,
  action: 'test.members.change_role',
  service: 'core',
  requestHash: fingerprint(`POST ${ROLE_ROUTE}`, {
    params: { memberId: MEMBER },
    query: {},
    body: BODY,
  }),
  idempotencyKey: 'k-1',
  ...overrides,
});

describe('step-up tokens', () => {
  let clock: FixedClock;
  let coreKeys: Awaited<ReturnType<typeof generateEs256KeyPair>>;

  const signer = (privateJwk: PrivateJwk = coreKeys.privateJwk) =>
    createStepUpSigner({ issuer: 'core', privateJwk, clock });
  const verifier = (audience = 'core') =>
    createStepUpVerifier({
      audience,
      trustedIssuers: { core: [coreKeys.publicJwk] },
      clock,
    });
  const reason = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return 'ACCEPTED';
    } catch (error) {
      return error instanceof StepUpError ? error.reason : 'OTHER';
    }
  };

  beforeAll(async () => {
    coreKeys = await generateEs256KeyPair('core-step-up-1');
  });

  beforeEach(() => {
    clock = new FixedClock(NOW);
  });

  it('proves exactly what it was signed for', async () => {
    const { token, expiresAt } = await signer().sign(roleGrant());
    expect(await verifier().verify(token)).toEqual(roleGrant());
    expect(expiresAt).toBe('2026-12-11T10:02:00.000Z');
  });

  it('names no business for an action on the account', async () => {
    const { token } = await signer().sign(roleGrant({ businessId: null }));
    expect((await verifier().verify(token)).businessId).toBeNull();
  });

  it('lives two minutes', async () => {
    const { token } = await signer().sign(roleGrant());
    clock.advance((STEP_UP_TTL_SECONDS - 1) * 1000);
    expect(await reason(verifier().verify(token))).toBe('ACCEPTED');
    clock.advance(10_000);
    expect(await reason(verifier().verify(token))).toBe('expired');
  });

  it('is for the service that runs the action, and no other', async () => {
    const { token } = await signer().sign(roleGrant());
    expect(await reason(verifier('sales').verify(token))).toBe('claims');
  });

  it('is signed by core, with a key core holds', async () => {
    const other = await generateEs256KeyPair('core-step-up-1');
    const { token } = await signer(other.privateJwk).sign(roleGrant());
    expect(await reason(verifier().verify(token))).toBe('signature');
    const stranger = await generateEs256KeyPair('stranger-1');
    const { token: unknown } = await signer(stranger.privateJwk).sign(
      roleGrant(),
    );
    expect(await reason(verifier().verify(unknown))).toBe('unknown-key');
  });

  it('refuses a token that would live longer than two minutes', async () => {
    const issuedAt = Math.floor(NOW.getTime() / 1000);
    const token = await new SignJWT({
      token_use: 'step_up',
      sup: STEP_UP,
      sid: SESSION,
      act: 'test.members.change_role',
      rh: 'a'.repeat(64),
      idk: 'k-1',
    })
      .setProtectedHeader({ alg: 'ES256', kid: coreKeys.privateJwk.kid })
      .setIssuer('core')
      .setAudience('core')
      .setSubject(USER)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 3600)
      .setJti(nextId())
      .sign(await importJWK(coreKeys.privateJwk, 'ES256'));
    expect(await reason(verifier().verify(token))).toBe('lifetime');
  });

  it.each([
    ['another kind of token', { token_use: 'user' }],
    ['no step-up it came from', { sup: undefined }],
    ['a step-up that is not a UUID', { sup: 'step-up-1' }],
    ['no action', { act: undefined }],
    ['no fingerprint', { rh: undefined }],
    ['no idempotency key', { idk: undefined }],
    ['a session that is not a UUID', { sid: 'session-1' }],
    ['a business that is not a UUID', { bid: 'shop' }],
  ])('refuses a token with %s', async (_label, claims) => {
    const issuedAt = Math.floor(NOW.getTime() / 1000);
    const token = await new SignJWT({
      token_use: 'step_up',
      sup: STEP_UP,
      sid: SESSION,
      act: 'test.members.change_role',
      rh: 'a'.repeat(64),
      idk: 'k-1',
      ...claims,
    })
      .setProtectedHeader({ alg: 'ES256', kid: coreKeys.privateJwk.kid })
      .setIssuer('core')
      .setAudience('core')
      .setSubject(USER)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 60)
      .setJti(nextId())
      .sign(await importJWK(coreKeys.privateJwk, 'ES256'));
    expect(await reason(verifier().verify(token))).toBe('claims');
  });
});

describe('a route that needs a step-up', () => {
  let app: INestApplication;
  let memory: MemoryLogger;
  let gateway: TokenSigner;
  let adminGateway: TokenSigner;
  let core: StepUpSigner;
  let clock: FixedClock;

  const http = () => request(app.getHttpServer());

  const userBearer = async (sessionId: string = SESSION) =>
    `Bearer ${await gateway.userToken({
      audience: 'core',
      userId: USER,
      tenantId: TENANT,
      businessId: BUSINESS,
      sessionId,
      permissions: ['members:manage'],
    })}`;

  const changeRole = async (
    grant: StepUpGrant | null,
    options: {
      key?: string | null;
      body?: object;
      memberId?: string;
      query?: string;
      sessionId?: string;
    } = {},
  ) => {
    const call = http()
      .post(`/things/roles/${options.memberId ?? MEMBER}${options.query ?? ''}`)
      .set('Authorization', await userBearer(options.sessionId));
    const key = options.key === undefined ? 'k-1' : options.key;
    if (key !== null) call.set('Idempotency-Key', key);
    if (grant) call.set('Step-Up-Token', (await core.sign(grant)).token);
    return call.send(options.body ?? BODY);
  };

  beforeAll(async () => {
    clock = new FixedClock(NOW);
    const gatewayKeys = await generateEs256KeyPair('gateway-1');
    const coreKeys = await generateEs256KeyPair('core-step-up-1');
    const adminKeys = await generateEs256KeyPair('admin-gateway-1');
    gateway = createTokenSigner({
      issuer: 'gateway',
      privateJwk: gatewayKeys.privateJwk,
    });
    adminGateway = createTokenSigner({
      issuer: 'admin-gateway',
      privateJwk: adminKeys.privateJwk,
    });
    core = createStepUpSigner({
      issuer: 'core',
      privateJwk: coreKeys.privateJwk,
      clock,
    });
    memory = createMemoryLogger();
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.register(memory.logger)],
      controllers: [SensitiveController],
      providers: [{ provide: APP_GUARD, useClass: InternalAuthGuard }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(
      internalAuth({
        verifier: createTokenVerifier({
          audience: 'core',
          trustedIssuers: {
            gateway: [gatewayKeys.publicJwk],
            'admin-gateway': [adminKeys.publicJwk],
          },
        }),
        logger: memory.logger,
        stepUp: {
          verifier: createStepUpVerifier({
            audience: 'core',
            trustedIssuers: { core: [coreKeys.publicJwk] },
            clock,
          }),
          actions: ACTIONS,
          fingerprint,
          // For the person, as their token says they are.
          waive: (person, action) =>
            person.setupOnly && action === 'test.keys.remove',
        },
      }),
    );
    setupHttpApp(app, { logger: memory.logger });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    memory.clear();
    clock.set(NOW);
  });

  it('runs with a token for exactly this request, and tells the handler which step-up it was', async () => {
    const answer = await changeRole(roleGrant());
    expect(answer.status).toBe(201);
    expect(answer.body).toEqual({ changed: true, stepUpId: STEP_UP });
  });

  it('refuses a member of HK’s staff, who has no step-up yet, with or without a token (ADR 0121)', async () => {
    const staffBearer = `Bearer ${await adminGateway.staffToken({
      audience: 'core',
      staffId: nextId(),
      sessionId: nextId(),
      permissions: [],
    })}`;
    const without = await http()
      .post(STAFF_ROUTE)
      .set('Authorization', staffBearer)
      .set('Idempotency-Key', 'k-1')
      .send({});
    expect(without.status).toBe(403);
    expect(without.body).toMatchObject({ code: 'PERMISSION_DENIED' });
    const withToken = await http()
      .post(STAFF_ROUTE)
      .set('Authorization', staffBearer)
      .set('Idempotency-Key', 'k-1')
      .set(
        'Step-Up-Token',
        (await core.sign(roleGrant({ action: 'test.platform.publish' }))).token,
      )
      .send({});
    expect(withToken.status).toBe(403);
    expect(withToken.body).toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('asks for a step-up when there is no token, naming the action', async () => {
    const answer = await changeRole(null);
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({
      code: 'STEP_UP_REQUIRED',
      details: { action: 'test.members.change_role' },
    });
  });

  it.each<[string, () => Promise<request.Response>]>([
    [
      'another body',
      () => changeRole(roleGrant(), { body: { roleId: nextId() } }),
    ],
    ['another member', () => changeRole(roleGrant(), { memberId: nextId() })],
    [
      'a query it was not given',
      () => changeRole(roleGrant(), { query: '?force=1' }),
    ],
    ['another idempotency key', () => changeRole(roleGrant(), { key: 'k-2' })],
    ['no idempotency key', () => changeRole(roleGrant(), { key: null })],
    ['another session', () => changeRole(roleGrant(), { sessionId: nextId() })],
    ['another person', () => changeRole(roleGrant({ userId: nextId() }))],
    ['another business', () => changeRole(roleGrant({ businessId: nextId() }))],
    ['no business', () => changeRole(roleGrant({ businessId: null }))],
    [
      'another action',
      () => changeRole(roleGrant({ action: 'test.keys.remove' })),
    ],
    [
      'a token for another service',
      () => changeRole(roleGrant({ service: 'sales' })),
    ],
  ])('refuses a token for %s', async (_label, send) => {
    const answer = await send();
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'STEP_UP_INVALID' });
  });

  it('refuses a token two minutes after it was given', async () => {
    const { token } = await core.sign(roleGrant());
    clock.advance((STEP_UP_TTL_SECONDS + 10) * 1000);
    const answer = await http()
      .post(`/things/roles/${MEMBER}`)
      .set('Authorization', await userBearer())
      .set('Idempotency-Key', 'k-1')
      .set('Step-Up-Token', token)
      .send(BODY);
    expect(answer.body).toMatchObject({ code: 'STEP_UP_INVALID' });
  });

  it('says why in the log, and never writes the token', async () => {
    const { token } = await core.sign(roleGrant());
    await http()
      .post(`/things/roles/${MEMBER}`)
      .set('Authorization', await userBearer())
      .set('Idempotency-Key', 'k-2')
      .set('Step-Up-Token', token)
      .send(BODY);
    const line = memory.entries.find(
      (entry) => entry.message === 'step-up token refused',
    );
    expect(line).toMatchObject({
      reason: 'mismatch',
      action: 'test.members.change_role',
    });
    expect(JSON.stringify(memory.entries)).not.toContain(token);
  });

  it('takes a step-up for the account, with a person token', async () => {
    const person = await gateway.personToken({
      audience: 'core',
      userId: USER,
      sessionId: SESSION,
      signedInAt: NOW.toISOString(),
      setupOnly: false,
    });
    const grant = roleGrant({
      businessId: null,
      action: 'test.keys.remove',
      requestHash: fingerprint(`DELETE ${KEY_ROUTE}`, {
        params: { keyId: KEY },
        query: {},
        body: null,
      }),
    });
    const answer = await http()
      .delete(`/me/keys/${KEY}`)
      .set('Authorization', `Bearer ${person}`)
      .set('Idempotency-Key', 'k-1')
      .set('Step-Up-Token', (await core.sign(grant)).token);
    expect(answer.status).toBe(200);
  });

  describe('when the service may waive it (ADR 0095)', () => {
    const remove = async (setupOnly: boolean, stepUp?: string) => {
      const person = await gateway.personToken({
        audience: 'core',
        userId: USER,
        sessionId: SESSION,
        signedInAt: NOW.toISOString(),
        setupOnly,
      });
      const sent = http()
        .delete(`/me/keys/${KEY}`)
        .set('Authorization', `Bearer ${person}`)
        .set('Idempotency-Key', 'k-1');
      return stepUp === undefined ? sent : sent.set('Step-Up-Token', stepUp);
    };

    it('runs without a token for a person it waives it for, and says so in the log', async () => {
      memory.clear();
      const answer = await remove(true);
      expect(answer.status).toBe(200);
      // Nothing was confirmed, so there is no step-up to name.
      expect(answer.body).toEqual({ removed: true, stepUpId: null });
      expect(
        memory.entries.find((entry) => entry.message === 'step-up waived'),
      ).toMatchObject({ action: 'test.keys.remove', userId: USER });
    });

    it('asks anyone else for one', async () => {
      const refused = await remove(false);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('STEP_UP_REQUIRED');
    });

    it('still refuses a token that is sent and is not good', async () => {
      const refused = await remove(true, 'not-a-token');
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('STEP_UP_INVALID');
    });
  });

  it('fails closed on a route whose action is not registered, or registered elsewhere', async () => {
    for (const path of ['/things/unregistered', '/things/elsewhere']) {
      const answer = await http()
        .post(path)
        .set('Authorization', await userBearer())
        .send({});
      expect(answer.status).toBe(500);
    }
  });
});

describe('a route that needs a step-up, in a service that cannot check one', () => {
  it('fails closed with a 500', async () => {
    const memory = createMemoryLogger();
    const gatewayKeys = await generateEs256KeyPair('gateway-1');
    const gateway = createTokenSigner({
      issuer: 'gateway',
      privateJwk: gatewayKeys.privateJwk,
    });
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.register(memory.logger)],
      controllers: [SensitiveController],
      providers: [{ provide: APP_GUARD, useClass: InternalAuthGuard }],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.use(
      internalAuth({
        verifier: createTokenVerifier({
          audience: 'core',
          trustedIssuers: { gateway: [gatewayKeys.publicJwk] },
        }),
        logger: memory.logger,
      }),
    );
    setupHttpApp(app, { logger: memory.logger });
    await app.init();
    try {
      const token = await gateway.userToken({
        audience: 'core',
        userId: USER,
        tenantId: TENANT,
        businessId: BUSINESS,
        sessionId: SESSION,
        permissions: ['members:manage'],
      });
      const answer = await request(app.getHttpServer())
        .post(`/things/roles/${MEMBER}`)
        .set('Authorization', `Bearer ${token}`)
        .send(BODY);
      expect(answer.status).toBe(500);
    } finally {
      await app.close();
    }
  });
});

describe('a service with step-up routes, at start (ADR 0086)', () => {
  @Controller('me')
  class Matching {
    @Delete('keys/:keyId')
    @RequirePerson()
    @RequireStepUp('test.keys.remove')
    @Idempotent()
    removeKey() {
      return {};
    }
  }

  const keysOnly = ACTIONS.filter(
    (entry) => entry.action === 'test.keys.remove',
  );

  it('starts when every route and every action match', () => {
    expect(() =>
      checkStepUpRoutes({
        service: 'core',
        controllers: [Matching],
        actions: keysOnly,
      }),
    ).not.toThrow();
  });

  it('ignores the actions of other services', () => {
    expect(() =>
      checkStepUpRoutes({
        service: 'core',
        controllers: [Matching],
        actions: [
          ...keysOnly,
          {
            ...keysOnly[0],
            action: 'test.sales.only',
            service: 'sales',
          } as StepUpAction,
        ],
      }),
    ).not.toThrow();
  });

  it('refuses to start, naming every mismatch', () => {
    // Not idempotent, one action unregistered, one registered elsewhere,
    // and two actions registered with no route.
    expect(() =>
      checkStepUpRoutes({
        service: 'core',
        controllers: [SensitiveController],
        actions: ACTIONS,
      }),
    ).toThrow(
      new RegExp(
        [
          'SensitiveController.changeRole needs a step-up and must be @Idempotent',
          'SensitiveController.unregistered needs "test.never.registered", which is not registered',
          'SensitiveController.elsewhere is POST /things/elsewhere, but "test.elsewhere" is registered as POST /somewhere/else',
        ].join('[\\s\\S]*'),
      ),
    );
    expect(() =>
      checkStepUpRoutes({
        service: 'core',
        controllers: [],
        actions: keysOnly,
      }),
    ).toThrow('"test.keys.remove" is registered, and no route needs it');
  });
});
