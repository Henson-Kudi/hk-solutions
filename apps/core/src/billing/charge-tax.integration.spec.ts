import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  signedUp,
} from '@hk/contracts/core-api';
import {
  BILLING_STAFF_PERMISSIONS,
  TAX_STANDING_PERMISSIONS,
} from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * ⚑ HK's charges under HK's standing in Cameroon (ADR 0128), with core's
 * real services, the real Cameroon pack and a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL. Its own server: a standing set here would tax the
 * charges of every other test that shares one.
 *
 * Sales costs 15 000 francs a month before tax, in the tests' own price
 * book. Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Meadow52-copper'; // gitleaks:allow (made up for the tests)
const HK_NIU = 'M099912345678Z';

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the tax on HK’s charges in Cameroon', () => {
  let server: TestServer;
  let people = 0;
  const staff = {
    staffId: randomUUID(),
    permissions: [
      BILLING_STAFF_PERMISSIONS.priceBooks,
      TAX_STANDING_PERMISSIONS.manage,
    ],
  };

  const publicly = async (route: string, body: object) =>
    request(server.app.getHttpServer())
      .post(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_FORWARD_SCOPE],
        })}`,
      )
      .send(body);

  /** A new owner's business in Douala, on Sales, its first charge issued. */
  const firstCharge = async () => {
    people += 1;
    const phone = `+2376000059${String(people).padStart(2, '0')}`;
    const made = await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Ada Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCodeOf(server),
    });
    const { userId } = signedUp.parse(made.body);
    await giveFakePasskey(server.parts.core.passkeys, userId);
    const { onboarding, billing, charging } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    const scope = { tenantId: business.tenantId, businessId: business.id };
    await billing.startSubscription({
      scope,
      actor: { userId, isOwner: true, permissions: [] },
      products: ['sales'],
      cycle: 'monthly',
    });
    return charging.issuePeriodCharge({ scope });
  };

  const stored = async (chargeId: string) =>
    (
      await server.schema.admin.query(
        `select amount, tax_treatment, tax_code, tax_amount, total, due
           from ${server.schema.name}.billing_charges where id = $1`,
        [chargeId],
      )
    ).rows[0];

  const setStanding = (kind: string, taxNumber?: string) =>
    server.parts.core.taxStandings.setTaxStanding({
      staff,
      country: 'CM',
      kind,
      ...(taxNumber ? { taxNumber } : {}),
    });

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    await server.parts.core.billing.publishPriceBook({ staff, book: CM_BOOK });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  // In order: each standing follows the one before.
  it('charges no tax while HK has no standing in Cameroon', async () => {
    const { charge } = await firstCharge();
    expect(charge).toMatchObject({ amount: '15000', due: '15000' });
    expect('tax' in charge).toBe(false);
    expect(await stored(charge.id)).toEqual({
      amount: '15000.0000',
      tax_treatment: null,
      tax_code: null,
      tax_amount: '0.0000',
      total: '15000.0000',
      due: '15000.0000',
    });
  });

  it('adds the Cameroon pack’s VAT once HK is registered there, and keeps it with the charge', async () => {
    const standing = await setStanding('registered', HK_NIU);
    const { charge } = await firstCharge();
    // 17.5% VAT and the 10% surcharge on it: 19.25% of 15 000, to the franc.
    expect(charge).toMatchObject({
      amount: '15000',
      tax: {
        treatment: 'standard',
        standingId: standing.id,
        taxCode: 'TVA_STD',
        amount: '2888',
        total: '17888',
      },
      due: '17888',
    });
    expect(await stored(charge.id)).toEqual({
      amount: '15000.0000',
      tax_treatment: 'standard',
      tax_code: 'TVA_STD',
      tax_amount: '2888.0000',
      total: '17888.0000',
      due: '17888.0000',
    });
  });

  it('makes it a reverse charge by customer: a Cameroon business always has its NIU', async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const standing = await setStanding('by_customer', HK_NIU);
    const { charge } = await firstCharge();
    expect(charge).toMatchObject({
      tax: {
        treatment: 'reverse_charge',
        standingId: standing.id,
        taxCode: null,
        amount: '0',
        total: '15000',
      },
      due: '15000',
    });
  });
});
