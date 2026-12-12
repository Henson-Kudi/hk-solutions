import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BILLING_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  billingAccountView,
  billingChangeView,
  chargeView,
  signedUp,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK, SUBSCRIPTION_ERRORS } from '@hk/core/billing/domain';
import {
  giveFakePasskey,
  type FakePasskeyDevice,
} from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Changing a subscription over HTTP (ADR 0103), as the gateway forwards
 * each request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented, and the prices are the
 * tests' own: 5 000 francs a month, Sales 10 000, Purchases 6 000.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const CANCEL = 'core.billing.cancel_subscription';
const ROUTES = CORE_BILLING_ROUTES;

interface Person {
  userId: string;
  sessionId: string;
  device: FakePasskeyDevice;
}

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('changing a subscription', () => {
  let server: TestServer;
  let owner: Person;
  let scope: { tenantId: string; businessId: string };
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const publicly = async (route: string, body: object) =>
    http()
      .post(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_FORWARD_SCOPE],
        })}`,
      )
      .send(body);

  const person = async (name: string): Promise<Person> => {
    people += 1;
    const phone = `+2376000056${String(people).padStart(2, '0')}`;
    const made = await publicly(CORE_AUTH_ROUTES.signUp, {
      name,
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    const { userId } = signedUp.parse(made.body);
    return {
      userId,
      sessionId: randomUUID(),
      device: await giveFakePasskey(server.parts.core.passkeys, userId),
    };
  };
  const personAuth = async (who: Person): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: who.userId,
      sessionId: who.sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const send = async (
    method: 'get' | 'post' | 'put',
    route: string,
    body?: object,
    options: {
      who?: Person;
      key?: string;
      stepUp?: string;
      permissions?: string[];
    } = {},
  ) => {
    const who = options.who ?? owner;
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who.userId,
          ...scope,
          sessionId: who.sessionId,
          permissions: options.permissions ?? [
            'billing:view',
            'billing:manage',
          ],
        })}`,
      );
    if (method !== 'get') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    if (options.stepUp) call.set(STEP_UP_TOKEN_HEADER, options.stepUp);
    return body === undefined ? call : call.send(body);
  };
  const change = async (
    method: 'post' | 'put',
    route: string,
    body?: object,
    options?: Parameters<typeof send>[3],
  ) => {
    const answer = await send(method, route, body, options);
    expect(answer.status).toBe(200);
    return billingChangeView.parse(answer.body);
  };
  const account = async () =>
    billingAccountView.parse((await send('get', ROUTES.account)).body);
  const askToPay = async () => {
    const answer = await send('post', ROUTES.charges);
    expect(answer.status).toBe(200);
    return chargeView.parse(answer.body);
  };
  /** As core/payments will tell billing: there is no route for it. */
  const pay = (chargeId: string, amount: string) =>
    server.parts.core.charging.confirmPayment({
      scope,
      chargeId,
      paymentId: randomUUID(),
      amount,
      currency: 'XAF',
      receivedAt: new Date().toISOString(),
    });
  const cancel = async () => {
    const key = randomUUID();
    const stepUp = await stepUpToken(server, await personAuth(owner), {
      action: CANCEL,
      businessId: scope.businessId,
      idempotencyKey: key,
      device: owner.device,
    });
    return change('post', ROUTES.cancel, undefined, { key, stepUp });
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    await server.parts.core.billing.publishPriceBook({
      staff: {
        staffId: randomUUID(),
        permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
      },
      book: CM_BOOK,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    const { onboarding, billing, businesses } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    const actor = { userId: owner.userId, isOwner: true, permissions: [] };
    await billing.startSubscription({
      scope,
      actor,
      products: ['sales'],
      cycle: 'monthly',
    });
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor, step });
    }
  }, 60_000);

  it('gives the charge to pay, the same one when asked again', async () => {
    const asked = await askToPay();
    expect(asked).toMatchObject({
      kind: 'renewal',
      status: 'OPEN',
      due: '15000',
      products: ['sales'],
    });
    expect(await askToPay()).toEqual(asked);
    expect((await account()).charges).toHaveLength(1);
  });

  it('adds a product during the trial at once, and makes the open charge again', async () => {
    const before = await askToPay();
    const key = randomUUID();
    const body = { products: ['purchases'] };
    const added = await change('post', ROUTES.addProducts, body, { key });
    expect(added.subscription.products).toEqual(['sales', 'purchases']);
    expect(added.addition).toBeNull();
    expect(added.periodCharge).toMatchObject({ due: '21000', status: 'OPEN' });
    expect(added.periodCharge?.id).not.toBe(before.id);
    // Sent again with its key, it is the same answer and nothing more.
    expect(await change('post', ROUTES.addProducts, body, { key })).toEqual(
      added,
    );
    expect((await account()).charges.map(({ status }) => status)).toEqual([
      'OPEN',
      'CANCELLED',
    ]);

    const twice = await send('post', ROUTES.addProducts, body);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe(SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT);
  });

  it('asks for an added product to be paid for once a period is paid', async () => {
    const first = await askToPay();
    await pay(first.id, '15000');
    const added = await change('post', ROUTES.addProducts, {
      products: ['purchases'],
    });
    expect(added.subscription.products).toEqual(['sales']);
    expect(added.addition).toMatchObject({
      kind: 'addition',
      status: 'OPEN',
      due: '6000',
      products: ['sales', 'purchases'],
    });
    expect((await account()).openAddition).toEqual(added.addition);
    await pay(added.addition?.id ?? '', '6000');
    const after = await account();
    expect(after.openAddition).toBeNull();
    expect(after.subscription?.products).toEqual(['sales', 'purchases']);
  });

  it('drops a product and switches the cycle for the next period, not before', async () => {
    await change('post', ROUTES.addProducts, { products: ['purchases'] });
    const dropped = await change('post', ROUTES.removeProducts, {
      products: ['purchases'],
    });
    expect(dropped.subscription).toMatchObject({
      products: ['sales', 'purchases'],
      atRenewal: { removeProducts: ['purchases'] },
    });
    const yearly = await change('put', ROUTES.cycle, { cycle: 'yearly' });
    expect(yearly.subscription).toMatchObject({
      cycle: 'monthly',
      atRenewal: { removeProducts: ['purchases'], cycle: 'yearly' },
    });
    // Ten months are charged for the year.
    expect(await askToPay()).toMatchObject({
      cycle: 'yearly',
      products: ['sales'],
      due: '150000',
    });
  });

  it('is cancelled only after a step-up for it, and can be resumed', async () => {
    await askToPay();
    const without = await send('post', ROUTES.cancel);
    expect(without.status).toBe(403);
    expect(without.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);
    expect((await account()).subscription?.cancelled).toBe(false);

    const cancelled = await cancel();
    expect(cancelled.subscription).toMatchObject({
      cancelled: true,
      products: ['sales'],
    });
    expect((await account()).openCharge).toBeNull();
    const added = await send('post', ROUTES.addProducts, {
      products: ['purchases'],
    });
    expect(added.status).toBe(409);
    expect(added.body.code).toBe(SUBSCRIPTION_ERRORS.CANCELLED);

    const resumed = await change('post', ROUTES.resume);
    expect(resumed.subscription.cancelled).toBe(false);
    expect((await askToPay()).due).toBe('15000');
  });

  it('says what cancelling does, and until when, before it is confirmed', async () => {
    const { trialEndsAt } = (await account()).subscription ?? {};
    const day = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'long',
      timeZone: 'Africa/Douala',
    }).format(new Date(trialEndsAt ?? 0));
    const started = await startStepUp(server, await personAuth(owner), {
      action: CANCEL,
      businessId: scope.businessId,
      idempotencyKey: randomUUID(),
    });
    expect(started.summary).toBe(
      `Cancel the subscription of Ada Boutique: it stays as it is until ${day}, with no refund, and will not be renewed`,
    );
  });

  it('is the owner’s to change: from the token, and from the role', async () => {
    const { access } = server.parts.core;
    const acting = { scope, actorUserId: owner.userId };
    const manager = await person('Cy Example');
    const roles = await access.listRoles(acting);
    await access.addMember({
      ...acting,
      userId: manager.userId,
      roleId: roles.find(({ key }) => key === 'manager')?.id ?? '',
    });
    const products = { products: ['purchases'] };
    const requests: ['post' | 'put', string, object | undefined][] = [
      ['post', ROUTES.charges, undefined],
      ['post', ROUTES.addProducts, products],
      ['post', ROUTES.removeProducts, products],
      ['put', ROUTES.cycle, { cycle: 'yearly' }],
      ['post', ROUTES.resume, undefined],
      ['post', ROUTES.cancel, undefined],
    ];
    for (const [method, route, body] of requests) {
      const asManager = await send(method, route, body, { who: manager });
      expect(asManager.status).toBe(403);
      const without = await send(method, route, body, {
        permissions: ['billing:view'],
      });
      expect(without.status).toBe(403);
      expect(without.body.code).not.toBe(STEP_UP_REFUSALS.REQUIRED);
    }
    const after = await account();
    expect(after.charges).toEqual([]);
    expect(after.subscription?.atRenewal.cycle).toBeNull();
  });

  it('refuses what it cannot read, and a product it cannot sell', async () => {
    for (const [method, route, body] of [
      ['post', ROUTES.addProducts, { products: [] }],
      ['post', ROUTES.addProducts, { products: ['core'] }],
      [
        'post',
        ROUTES.addProducts,
        { products: ['crm'], collection: 'automatic' },
      ],
      ['put', ROUTES.cycle, { cycle: 'weekly' }],
    ] as const) {
      expect((await send(method, route, body)).status).toBe(400);
    }
    const unsold = await send('post', ROUTES.addProducts, {
      products: ['crm'],
    });
    expect(unsold.status).toBe(422);
  });

  it('writes each change in the trail of the business: who, what, its step-up, never an amount', async () => {
    const charge = await askToPay();
    await change('put', ROUTES.cycle, { cycle: 'yearly' });
    await cancel();
    const { rows } = await server.schema.admin.query(
      `select actor_type, actor_id, action, entity_type, entity_id, details
         from ${server.schema.name}.audit_events
        where business_id = $1
          and entity_type in ('core.subscription', 'core.charge')
        order by sequence`,
      [scope.businessId],
    );
    const by = { actor_type: 'user', actor_id: owner.userId };
    expect(rows).toEqual([
      expect.objectContaining({
        ...by,
        action: 'create',
        entity_type: 'core.subscription',
      }),
      {
        ...by,
        action: 'create',
        entity_type: 'core.charge',
        entity_id: charge.id,
        details: { kind: 'renewal', collection: 'manual', status: 'OPEN' },
      },
      expect.objectContaining({
        ...by,
        action: 'update',
        details: { change: 'switch_cycle', cycle: 'yearly' },
      }),
      // Made again by billing itself, because the cycle changed.
      expect.objectContaining({
        actor_type: 'system',
        actor_id: null,
        entity_type: 'core.charge',
      }),
      expect.objectContaining({
        ...by,
        action: 'update',
        details: { change: 'cancel', stepUpId: expect.any(String) },
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain('150000');
  });
});
