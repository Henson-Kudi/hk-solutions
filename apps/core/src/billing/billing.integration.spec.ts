import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BILLING_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  billingAccountView,
  entitlementList,
  offerView,
  quoteView,
  signedUp,
} from '@hk/contracts/core-api';
import {
  BILLING_APP_ERRORS,
  BILLING_STAFF_PERMISSIONS,
} from '@hk/core/billing/application';
import { BILLING_ERRORS, CM_BOOK } from '@hk/core/billing/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * What a business has and what it pays, over HTTP (ADR 0101), as the
 * gateway forwards each request. Core's real services on a real
 * PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented, and the prices are the
 * tests' own.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const { entitlements: ENTITLEMENTS, account: ACCOUNT } = CORE_BILLING_ROUTES;
const quoteRoute = (products: string, cycle = 'monthly'): string =>
  `${CORE_BILLING_ROUTES.quote}?products=${products}&cycle=${cycle}`;

interface Scope {
  tenantId: string;
  businessId: string;
}

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('what a business has and pays', () => {
  let server: TestServer;
  let owner: string;
  let scope: Scope;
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

  const person = async (name: string): Promise<string> => {
    people += 1;
    const phone = `+2376000055${String(people).padStart(2, '0')}`;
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
    await giveFakePasskey(server.parts.core.passkeys, userId);
    return userId;
  };

  const opened = async (userId: string, niu: string): Promise<Scope> => {
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu, tax_regime: 'real' },
    });
    return { tenantId: business.tenantId, businessId: business.id };
  };

  const get = async (
    who: string,
    route: string,
    options: { permissions?: string[]; in?: Scope } = {},
  ) =>
    http()
      .get(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who,
          ...(options.in ?? scope),
          sessionId: randomUUID(),
          permissions: options.permissions ?? ['billing:view'],
        })}`,
      );
  const accountOf = async (who = owner) => {
    const answer = await get(who, ACCOUNT);
    expect(answer.status).toBe(200);
    return billingAccountView.parse(answer.body);
  };
  const standings = async (who = owner, permissions?: string[]) => {
    const answer = await get(who, ENTITLEMENTS, { permissions });
    expect(answer.status).toBe(200);
    return Object.fromEntries(
      entitlementList
        .parse(answer.body)
        .entitlements.map(({ product, standing }) => [product, standing]),
    );
  };

  const subscribe = async (): Promise<void> => {
    const { billing, businesses } = server.parts.core;
    const actor = { userId: owner, isOwner: true, permissions: [] };
    await billing.startSubscription({
      scope,
      actor,
      products: ['sales'],
      cycle: 'monthly',
    });
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor, step });
    }
  };

  const member = async (role: string): Promise<string> => {
    const { access } = server.parts.core;
    const acting = { scope, actorUserId: owner };
    const userId = await person('Cy Example');
    const roles = await access.listRoles(acting);
    await access.addMember({
      ...acting,
      userId,
      roleId: roles.find(({ key }) => key === role)?.id ?? '',
    });
    return userId;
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
    scope = await opened(owner, 'M012345678901A');
  }, 60_000);

  it('has core alone, and nothing to pay, before it chooses its products', async () => {
    expect(await standings()).toEqual({ core: 'ACTIVE' });
    expect(await accountOf()).toEqual({
      subscription: null,
      openCharge: null,
      openAddition: null,
      credit: {},
      charges: [],
      creditEntries: [],
    });
  });

  it('says what it may choose: what the book sells and the country offers', async () => {
    const answer = await get(owner, CORE_BILLING_ROUTES.offer);
    expect(answer.status).toBe(200);
    const offer = offerView.parse(answer.body);
    // The test book prices Payroll, which Cameroon's pack does not offer yet.
    expect(offer.products.map(({ key, status }) => [key, status])).toEqual([
      ['sales', 'AVAILABLE'],
      ['purchases', 'AVAILABLE'],
      ['inventory', 'AVAILABLE'],
      ['pos', 'AVAILABLE'],
      ['hr', 'AVAILABLE'],
    ]);
    expect(offer.bundles.map(({ key }) => key)).toEqual(['retail']);
    expect(offer).toMatchObject({
      currency: 'XAF',
      base: { monthly: '5000', included: { users: 2, branches: 1 } },
      yearlyMonthsCharged: 10,
      trialDays: 30,
    });
  });

  it('says what a choice would cost, line by line', async () => {
    const answer = await get(owner, quoteRoute('pos,sales,inventory'));
    expect(answer.status).toBe(200);
    expect(quoteView.parse(answer.body)).toEqual({
      currency: 'XAF',
      cycle: 'monthly',
      lines: [
        { kind: 'base', key: 'base', quantity: 1, amount: '5000' },
        { kind: 'product', key: 'sales', quantity: 1, amount: '10000' },
        { kind: 'product', key: 'inventory', quantity: 1, amount: '8000' },
        { kind: 'product', key: 'pos', quantity: 1, amount: '7000' },
        { kind: 'bundle', key: 'retail', quantity: 1, amount: '-2500' },
      ],
      monthly: '27500',
      periodMonths: 1,
      monthsCharged: 1,
      total: '27500',
      included: { users: 3, branches: 1, warehouses: 1 },
      extras: {},
    });
    const yearly = await get(owner, quoteRoute('sales', 'yearly'));
    expect(yearly.body).toMatchObject({
      monthly: '15000',
      periodMonths: 12,
      monthsCharged: 10,
      total: '150000',
    });
  });

  it('counts what the business uses past what is included', async () => {
    await subscribe();
    const { locations } = server.parts.core;
    await locations.createBranch({
      scope,
      actor: { userId: owner, isOwner: true, permissions: [], branchIds: null },
      name: 'Douala',
      code: 'DLA',
    });
    const answer = await get(owner, quoteRoute('sales'));
    expect(answer.body).toMatchObject({
      monthly: '20000',
      extras: { branches: 1 },
    });
  });

  it('refuses a product it cannot sell, and a question it cannot read', async () => {
    const unsold = await get(owner, quoteRoute('crm'));
    expect(unsold.status).toBe(422);
    expect(unsold.body.code).toBe(BILLING_ERRORS.PRODUCT_NOT_OFFERED);
    const alone = await get(owner, quoteRoute('pos'));
    expect(alone.status).toBe(422);
    expect(alone.body.code).toBe(BILLING_ERRORS.REQUIREMENT_MISSING);
    expect((await get(owner, quoteRoute('nothing'))).status).toBe(400);
    expect((await get(owner, CORE_BILLING_ROUTES.quote)).status).toBe(400);
  });

  it('says so when its country has no prices', async () => {
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId: owner,
      country: 'AE',
      name: 'Ada Trading',
      legalForm: 'llc',
      registration: {
        emirate: 'dubai',
        establishment: 'mainland',
        vat_status: 'not_registered',
      },
    });
    const answer = await get(owner, quoteRoute('sales'), {
      in: { tenantId: business.tenantId, businessId: business.id },
    });
    expect(answer.status).toBe(404);
    expect(answer.body.code).toBe(BILLING_APP_ERRORS.PRICE_BOOK_NOT_FOUND);
  });

  it('shows a trial, then the charge, then what paying it gave', async () => {
    await subscribe();
    expect(await standings()).toEqual({ core: 'ACTIVE', sales: 'TRIAL' });
    const trial = await accountOf();
    expect(trial.subscription).toEqual({
      products: ['sales'],
      cycle: 'monthly',
      period: null,
      trialEndsAt: expect.any(String),
      cancelled: false,
      atRenewal: { removeProducts: [], cycle: null, newPricesFrom: null },
    });

    const { charging } = server.parts.core;
    const issued = await charging.issuePeriodCharge({ scope });
    const owed = await accountOf();
    expect(owed.openCharge).toMatchObject({
      id: issued.charge.id,
      status: 'OPEN',
      currency: 'XAF',
      due: '15000',
      products: ['sales'],
      quote: { total: '15000' },
    });
    expect(owed.charges).toEqual([owed.openCharge]);

    // Too little first: kept as credit, and the charge stays to be paid.
    const pay = (amount: string) =>
      charging.confirmPayment({
        scope,
        chargeId: issued.charge.id,
        paymentId: randomUUID(),
        amount,
        currency: 'XAF',
        receivedAt: new Date().toISOString(),
      });
    await pay('4000');
    const credited = await accountOf();
    expect(credited.credit).toEqual({ XAF: '4000' });
    expect(credited.creditEntries).toEqual([
      expect.objectContaining({ amount: '4000', reason: 'payment_credited' }),
    ]);
    expect(credited.openCharge).toMatchObject({ status: 'OPEN' });

    await pay('15000');
    const paid = await accountOf();
    expect(paid.openCharge).toBeNull();
    expect(paid.charges).toEqual([
      expect.objectContaining({
        status: 'PAID',
        paidAt: expect.any(String),
      }),
    ]);
    // Paid during the trial: the period starts when it ends, so no trial
    // day is lost (ADR 0047), and until then it is still the trial.
    expect(paid.subscription?.period).toEqual({
      startsAt: trial.subscription?.trialEndsAt,
      endsAt: expect.any(String),
    });
    expect(await standings()).toEqual({ core: 'ACTIVE', sales: 'TRIAL' });
  });

  it('shows the products to every member, and the money to those who may see it', async () => {
    await subscribe();
    const cashier = await member('cashier');
    const accountant = await member('accountant');
    expect(await standings(cashier, [])).toMatchObject({ sales: 'TRIAL' });
    expect((await accountOf(accountant)).subscription).not.toBeNull();
    for (const route of [
      ACCOUNT,
      quoteRoute('sales'),
      CORE_BILLING_ROUTES.offer,
    ]) {
      // The role does not allow it, whatever the token says.
      expect((await get(cashier, route)).status).toBe(403);
      // The token does not say it.
      const without = await get(owner, route, { permissions: [] });
      expect(without.status).toBe(403);
    }
  });

  it('shows nothing of a business to someone outside it', async () => {
    await subscribe();
    const stranger = await person('Di Example');
    for (const route of [ENTITLEMENTS, ACCOUNT, quoteRoute('sales')]) {
      expect((await get(stranger, route)).status).toBe(403);
    }
    const theirs = await opened(stranger, 'M012345678901B');
    const answer = await get(stranger, ACCOUNT, { in: theirs });
    expect(answer.body).toMatchObject({ subscription: null, charges: [] });
  });
});
