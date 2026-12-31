import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  signedUp,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { STAFF_PERMISSIONS } from '@hk/core/entitlements/application';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * What HK's staff do to a business, in its trail and in the platform's
 * (ADR 0125), through core's real services on a real PostgreSQL, with
 * core's migrations applied. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Lantern58-quiet'; // gitleaks:allow (made up for the tests)

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('staff actions in the audit trails (ADR 0125)', () => {
  let server: TestServer;
  let scope: { tenantId: string; businessId: string };
  let people = 0;

  const support = {
    staffId: randomUUID(),
    permissions: [
      STAFF_PERMISSIONS.grant,
      STAFF_PERMISSIONS.setPolicy,
      BILLING_STAFF_PERMISSIONS.priceBooks,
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

  const signUp = async (): Promise<string> => {
    people += 1;
    const phone = `+2376000057${String(people).padStart(2, '0')}`;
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
    // An owner needs a strong factor before starting a business.
    await giveFakePasskey(server.parts.core.passkeys, userId);
    return userId;
  };

  const businessTrail = async (entityId: string) =>
    (
      await server.schema.admin.query(
        `select actor_type, actor_id, action, entity_type, details
           from ${server.schema.name}.audit_events
          where business_id = $1 and entity_id = $2
          order by sequence`,
        [scope.businessId, entityId],
      )
    ).rows;

  const platformTrail = async (entityId: string) =>
    (
      await server.schema.admin.query(
        `select actor_type, actor_id, action, entity_type, details
           from ${server.schema.name}.platform_audit_events
          where entity_id = $1
          order by sequence`,
        [entityId],
      )
    ).rows;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId: await signUp(),
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
  }, 60_000);

  it('puts a grant and its taking back in the business’s trail and the platform’s, by the staff member', async () => {
    const { entitlements } = server.parts.core;
    const claim = await entitlements.grant({
      staff: support,
      scope,
      product: 'sales',
      included: {},
      reason: 'Pilot customer in Douala',
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    await entitlements.revokeGrant({
      staff: support,
      scope,
      claimId: claim.id,
    });

    const by = { actor_type: 'staff', actor_id: support.staffId };
    const entity = { entity_type: 'core.entitlement_claim' };
    expect(await businessTrail(claim.id)).toEqual([
      expect.objectContaining({ ...by, ...entity, action: 'create' }),
      expect.objectContaining({ ...by, ...entity, action: 'update' }),
    ]);
    const platform = await platformTrail(claim.id);
    expect(platform).toEqual([
      expect.objectContaining({ ...by, ...entity, action: 'create' }),
      expect.objectContaining({ ...by, ...entity, action: 'update' }),
    ]);
    for (const row of platform) {
      expect(row.details).toMatchObject({
        product: 'sales',
        tenantId: scope.tenantId,
        businessId: scope.businessId,
      });
    }
  });

  it('puts HK’s policy and a price book in the platform trail only', async () => {
    const { entitlements, billing } = server.parts.core;
    const before = await entitlements.getPolicy();
    await entitlements.setPolicy({
      staff: support,
      graceDays: 7,
      readOnlyDays: 30,
      version: before.version,
    });
    const book = await billing.publishPriceBook({
      staff: support,
      book: { ...CM_BOOK, id: `cm-trail-${randomUUID()}` },
    });

    const by = { actor_type: 'staff', actor_id: support.staffId };
    expect(await platformTrail('platform')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...by,
          entity_type: 'core.entitlement_policy',
        }),
      ]),
    );
    expect(await platformTrail(book.id)).toEqual([
      expect.objectContaining({ ...by, entity_type: 'core.price_book' }),
    ]);
    const { rows } = await server.schema.admin.query(
      `select count(*)::int as n from ${server.schema.name}.audit_events
        where entity_id in ('platform', $1)`,
      [book.id],
    );
    expect(rows[0].n).toBe(0);
  });
});
