import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BUSINESS_ROUTES,
  CORE_ME_ROUTES,
  CORE_ACCOUNT_ROUTES,
  CORE_ONBOARDING_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  booksSetUp,
  chartImportPreview,
  businessStarted,
  businessView,
  myBusinesses,
  onboardingProgress,
  productsChosen,
  registrationChecked,
  signedUp,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { AE_BOOK, CM_BOOK } from '@hk/core/billing/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { ONBOARDING_ERRORS } from '@hk/core/onboarding/domain';
import { cmPack } from '@hk/country-packs/cm';
import { TENANCY_ERRORS } from '@hk/core/tenancy/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Setting a business up over HTTP (ADR 0098), as the gateway forwards each
 * request: a person token to create it, a user token for the rest. Core's
 * real services on a real PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const NIU = 'M012345678901A';

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const CM = {
  country: 'CM',
  name: 'Bea Boutique',
  legalForm: 'sarl',
  registration: { niu: NIU, tax_regime: 'real' },
};

describeWithPostgres('setting a business up', () => {
  let server: TestServer;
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

  /** An account with a verified phone number, and a passkey unless told not. */
  const person = async (withPasskey = true): Promise<string> => {
    people += 1;
    const phone = `+2376000052${String(people).padStart(2, '0')}`;
    const made = await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Bea Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    const { userId } = signedUp.parse(made.body);
    if (withPasskey) {
      await giveFakePasskey(server.parts.core.passkeys, userId);
    }
    return userId;
  };

  const personAuth = async (userId: string): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId,
      sessionId: randomUUID(),
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const start = async (
    userId: string,
    body: object = CM,
    key: string | null = randomUUID(),
  ) => {
    const call = http()
      .post(CORE_ME_ROUTES.businesses)
      .set('Authorization', await personAuth(userId));
    if (key !== null) call.set('Idempotency-Key', key);
    return call.send(body);
  };

  interface Scope {
    tenantId: string;
    businessId: string;
  }
  const opened = async (userId: string, body: object = CM): Promise<Scope> => {
    const answer = await start(userId, body);
    expect(answer.status).toBe(201);
    const { tenantId, businessId } = businessStarted.parse(answer.body);
    return { tenantId, businessId };
  };

  /** A request in the business, as the gateway forwards it once admitted. */
  const send = async (
    userId: string,
    { tenantId, businessId }: Scope,
    method: 'get' | 'post',
    route: string,
    body?: object,
    permissions: string[] = [],
  ) => {
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId,
          tenantId,
          businessId,
          sessionId: randomUUID(),
          permissions,
        })}`,
      );
    if (method === 'post') call.set('Idempotency-Key', randomUUID());
    return body === undefined ? call : call.send(body);
  };

  const books = (userId: string, scope: Scope, chart: object) =>
    send(userId, scope, 'post', CORE_ONBOARDING_ROUTES.books, { chart });
  const choose = (userId: string, scope: Scope, products: string[]) =>
    send(userId, scope, 'post', CORE_ONBOARDING_ROUTES.products, {
      products,
      cycle: 'monthly',
    });
  const progressOf = async (userId: string, scope: Scope) => {
    const answer = await send(
      userId,
      scope,
      'get',
      CORE_ONBOARDING_ROUTES.progress,
    );
    expect(answer.status).toBe(200);
    return onboardingProgress.parse(answer.body);
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    for (const book of [CM_BOOK, AE_BOOK]) {
      await server.parts.core.billing.publishPriceBook({
        staff: {
          staffId: randomUUID(),
          permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
        },
        book,
      });
    }
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it.each([
    ['Cameroon', CM],
    [
      'the Emirates',
      {
        country: 'AE',
        name: 'Bea Trading',
        legalForm: 'llc',
        registration: {
          emirate: 'dubai',
          establishment: 'mainland',
          vat_status: 'not_registered',
        },
      },
    ],
  ])('goes from nothing to open and on trial, in %s', async (_where, body) => {
    const userId = await person();
    const made = await start(userId, body);
    expect(made.status).toBe(201);
    const started = businessStarted.parse(made.body);
    expect(started.progress).toMatchObject({ next: 'books', complete: false });
    const scope = {
      tenantId: started.tenantId,
      businessId: started.businessId,
    };

    const withBooks = await books(userId, scope, { from: 'template' });
    expect(withBooks.status).toBe(200);
    expect(booksSetUp.parse(withBooks.body)).toMatchObject({
      chartCreated: true,
      fiscalYearOpened: { startDate: expect.any(String) },
      progress: { next: 'products', complete: false },
    });

    const withProducts = await choose(userId, scope, ['sales']);
    expect(withProducts.status).toBe(200);
    expect(productsChosen.parse(withProducts.body)).toMatchObject({
      started: true,
      products: ['sales'],
      cycle: 'monthly',
      trialEndsAt: expect.any(String),
      progress: { next: null, complete: true },
    });
    expect(await progressOf(userId, scope)).toMatchObject({ complete: true });

    const mine = await http()
      .get(CORE_ME_ROUTES.businesses)
      .set('Authorization', await personAuth(userId));
    expect(myBusinesses.parse(mine.body).businesses).toEqual([
      expect.objectContaining({
        businessId: scope.businessId,
        status: 'ACTIVE',
        isOwner: true,
      }),
    ]);
  });

  it('starts in Cameroon without the NIU and tax regime, and says they are still to come (ADR 0139)', async () => {
    const userId = await person();
    const scope = await opened(userId, {
      country: 'CM',
      name: 'Bea Kiosk',
      legalForm: 'sarl',
    });
    const seen = await send(
      userId,
      scope,
      'get',
      CORE_BUSINESS_ROUTES.business,
    );
    expect(seen.status).toBe(200);
    expect(businessView.parse(seen.body)).toMatchObject({
      registration: {},
      registrationMissing: ['niu', 'tax_regime'],
    });
  });

  describe('checking registration numbers (ADR 0139)', () => {
    const check = async (userId: string, body: object) =>
      http()
        .post(CORE_ME_ROUTES.registrationCheck)
        .set('Authorization', await personAuth(userId))
        .send(body);

    it('warns of a number another of the person’s businesses has, and never sends a number back', async () => {
      const userId = await person();
      const first = await opened(userId);
      const answer = await check(userId, {
        country: 'CM',
        registration: { niu: NIU },
      });
      expect(answer.status).toBe(200);
      expect(registrationChecked.parse(answer.body)).toEqual({
        shared: [
          {
            field: 'niu',
            businessId: first.businessId,
            businessName: 'Bea Boutique',
          },
        ],
      });
      expect(JSON.stringify(answer.body)).not.toContain(NIU);

      // Not against the business itself, when it is the one changing.
      const itself = await check(userId, {
        country: 'CM',
        registration: { niu: NIU },
        businessId: first.businessId,
      });
      expect(registrationChecked.parse(itself.body).shared).toEqual([]);
    });

    it('never compares another person’s businesses', async () => {
      await opened(await person());
      const answer = await check(await person(), {
        country: 'CM',
        registration: { niu: NIU },
      });
      expect(registrationChecked.parse(answer.body).shared).toEqual([]);
    });

    it('refuses a number the country refuses, as saving it would', async () => {
      const answer = await check(await person(), {
        country: 'CM',
        registration: { niu: 'nonsense' },
      });
      expect(answer.status).toBe(422);
      expect(answer.body.code).toBe(TENANCY_ERRORS.REGISTRATION_INVALID);
    });
  });

  it('makes one business for a key, and needs one', async () => {
    const userId = await person();
    const key = randomUUID();
    const first = await start(userId, CM, key);
    const again = await start(userId, CM, key);
    expect(first.status).toBe(201);
    expect(again.body).toEqual(first.body);
    // The answer is kept with the key: no registration number in it.
    expect(JSON.stringify(first.body)).not.toContain(NIU);
    expect((await start(userId, CM, null)).status).toBe(400);

    const mine = await http()
      .get(CORE_ME_ROUTES.businesses)
      .set('Authorization', await personAuth(userId));
    expect(myBusinesses.parse(mine.body).businesses).toHaveLength(1);
  });

  it('is refused to a person with neither a passkey nor the authenticator', async () => {
    const answer = await start(await person(false));
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe(ONBOARDING_ERRORS.STRONG_FACTOR_REQUIRED);
  });

  it('refuses what the country does not have, and another person’s account', async () => {
    const userId = await person();
    for (const [wrong, status] of [
      [{ country: 'ZZ' }, 404],
      [{ legalForm: 'llc' }, 422],
      [{ registration: { niu: 'nonsense', tax_regime: 'real' } }, 422],
    ] as const) {
      const answer = await start(userId, { ...CM, ...wrong });
      expect(answer.status).toBe(status);
    }
    const theirs = await opened(await person());
    const joining = await start(userId, { ...CM, tenantId: theirs.tenantId });
    expect(joining.status).toBe(403);
  });

  it('keeps what is there when a step is asked for again', async () => {
    const userId = await person();
    const scope = await opened(userId);
    await books(userId, scope, { from: 'template' });
    const again = booksSetUp.parse(
      (await books(userId, scope, { from: 'template' })).body,
    );
    expect(again).toMatchObject({
      chartCreated: false,
      fiscalYearOpened: null,
    });

    await choose(userId, scope, ['sales']);
    const other = productsChosen.parse(
      (await choose(userId, scope, ['purchases'])).body,
    );
    expect(other).toMatchObject({ started: false, products: ['sales'] });
  });

  it('takes the products first too', async () => {
    const userId = await person();
    const scope = await opened(userId);
    const first = productsChosen.parse(
      (await choose(userId, scope, ['sales'])).body,
    );
    expect(first.progress).toMatchObject({ next: 'books', complete: false });
    const last = booksSetUp.parse(
      (await books(userId, scope, { from: 'template' })).body,
    );
    expect(last.progress.complete).toBe(true);
  });

  /**
   * A chart file holding only the accounts of Cameroon's template that play
   * core's roles: enough for the books, not for Sales (ADR 0145).
   */
  const coreOnlyCsv = () => {
    const core = new Set(cmPack.chart.requiredRoles['core'] ?? []);
    const rows = (cmPack.chart.templates[0]?.accounts ?? [])
      .filter(
        (account) =>
          account.systemRole !== undefined && core.has(account.systemRole),
      )
      .map((account) =>
        [
          account.code,
          account.name.en.replaceAll(',', ' '),
          account.name.fr.replaceAll(',', ' '),
          account.type,
          account.subtype,
          account.systemRole,
        ].join(','),
      );
    return ['code,name_en,name_fr,type,subtype,role', ...rows].join('\n');
  };

  it('refuses products whose accounts an imported chart lacks (ADR 0145)', async () => {
    const userId = await person();
    const scope = await opened(userId);
    const made = await books(userId, scope, {
      from: 'import',
      csv: coreOnlyCsv(),
    });
    expect(made.status).toBe(200);
    const refused = await choose(userId, scope, ['sales']);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe(ONBOARDING_ERRORS.CHART_ROLES_MISSING);
    expect((await progressOf(userId, scope)).next).toBe('products');

    const missing = await send(
      userId,
      scope,
      'get',
      `${CORE_ACCOUNT_ROUTES.missingRoles}?products=sales`,
      undefined,
      ['accounts:view'],
    );
    expect(missing.status).toBe(200);
    expect(
      missing.body.roles.map((one: { role: string }) => one.role),
    ).toContain('ar.trade');
  });

  it('asks an import for the accounts of products chosen first (ADR 0146)', async () => {
    const userId = await person();
    const scope = await opened(userId);
    expect((await choose(userId, scope, ['sales'])).status).toBe(200);
    const preview = await send(
      userId,
      scope,
      'post',
      CORE_ACCOUNT_ROUTES.importPreview,
      { csv: coreOnlyCsv() },
      ['accounts:create'],
    );
    expect(preview.status).toBe(200);
    expect(chartImportPreview.parse(preview.body).unmappedRoles).toContain(
      'ar.trade',
    );
  });

  it('refuses a chart file that is not one, and leaves the books to do', async () => {
    const userId = await person();
    const scope = await opened(userId);
    const answer = await books(userId, scope, {
      from: 'import',
      csv: 'colour,size\nred,12',
    });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.status).toBeLessThan(500);
    expect((await progressOf(userId, scope)).next).toBe('books');
  });

  it('is the owner’s alone, whatever a token says', async () => {
    const userId = await person();
    const scope = await opened(userId);
    const { access } = server.parts.core;
    const acting = { scope, actorUserId: userId };
    const manager = (await access.listRoles(acting)).find(
      ({ key }) => key === 'manager',
    );
    const colleague = await person();
    await access.addMember({
      ...acting,
      userId: colleague,
      roleId: manager?.id ?? '',
    });
    const stranger = await person();
    for (const [who, code] of [
      [colleague, ONBOARDING_ERRORS.ACCESS_DENIED],
      [stranger, IDENTITY_ERRORS.ACCESS_DENIED],
    ] as const) {
      for (const [method, route, body] of [
        ['get', CORE_ONBOARDING_ROUTES.progress, undefined],
        ['post', CORE_ONBOARDING_ROUTES.books, { chart: { from: 'template' } }],
        [
          'post',
          CORE_ONBOARDING_ROUTES.products,
          { products: ['sales'], cycle: 'monthly' },
        ],
      ] as const) {
        const answer = await send(who, scope, method, route, body, [
          'accounts:create',
          'billing:manage',
        ]);
        expect(answer.status).toBe(403);
        expect(answer.body.code).toBe(code);
      }
    }
    expect(await progressOf(userId, scope)).toMatchObject({ next: 'books' });
  });
});
