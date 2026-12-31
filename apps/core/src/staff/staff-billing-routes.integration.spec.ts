import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_STAFF_BILLING_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  billingChangeView,
  claimList,
  claimView,
  entitlementPolicyView,
  publishedPriceBook,
  signedUp,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { STAFF_PERMISSIONS } from '@hk/core/entitlements/application';
import { giveFakePasskey } from '@hk/core/identity/application';
import { IDEMPOTENCY_KEY_HEADER } from '@hk/platform/idempotency';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * What HK's staff do to a business's entitlements and prices, and to HK's
 * price books and policy, over HTTP as the admin gateway forwards each
 * request (ADR 0124, ADR 0125). Core's real services on a real
 * PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented, and the prices are the
 * tests' own.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Orchard41-amber'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_STAFF_BILLING_ROUTES;
const DAY = 86_400_000;

const at = (route: string, params: Record<string, string>) =>
  Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, value),
    route,
  );

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the billing and entitlement routes of HK staff', () => {
  let server: TestServer;
  let owner: string;
  let scope: { tenantId: string; businessId: string };
  let people = 0;

  const EVERYTHING = [
    STAFF_PERMISSIONS.viewClaims,
    STAFF_PERMISSIONS.grant,
    STAFF_PERMISSIONS.setPolicy,
    BILLING_STAFF_PERMISSIONS.priceBooks,
  ];
  const ada = { staffId: randomUUID(), permissions: EVERYTHING };
  const bea = { staffId: randomUUID(), permissions: EVERYTHING };

  const http = () => request(server.app.getHttpServer());

  /** As the admin gateway forwards a staff member's request. */
  const asStaff = async (
    who: { staffId: string; permissions: string[] },
    method: 'get' | 'post' | 'put' | 'delete',
    route: string,
    options: { body?: object; key?: string } = {},
  ) => {
    let sent = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.adminGateway.staffToken({
          audience: 'core',
          staffId: who.staffId,
          sessionId: randomUUID(),
          permissions: who.permissions,
        })}`,
      );
    if (options.key) sent = sent.set(IDEMPOTENCY_KEY_HEADER, options.key);
    return options.body ? sent.send(options.body) : sent;
  };

  const onBusiness = (route: string, more: Record<string, string> = {}) =>
    at(route, { ...scope, ...more });

  const grantBody = (reason = 'Pilot customer in Douala') => ({
    product: 'sales',
    included: {},
    reason,
    endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
  });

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

  const signUp = async (): Promise<string> => {
    people += 1;
    const phone = `+2376000058${String(people).padStart(2, '0')}`;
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

  const trailRows = async (table: string, entityId: string) =>
    (
      await server.schema.admin.query(
        `select actor_type, actor_id from ${server.schema.name}.${table}
          where entity_id = $1 order by sequence`,
        [entityId],
      )
    ).rows;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    await server.parts.core.billing.publishPriceBook({
      staff: ada,
      book: CM_BOOK,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await signUp();
    const { onboarding, billing } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: owner,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    await billing.startSubscription({
      scope,
      actor: { userId: owner, isOwner: true, permissions: [] },
      products: ['sales'],
      cycle: 'monthly',
    });
  }, 60_000);

  describe('grants', () => {
    it('grants a product, in the business’s trail and the platform’s, as the staff member', async () => {
      const made = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body: grantBody(),
        key: randomUUID(),
      });
      expect(made.status).toBe(201);
      const claim = claimView.parse(made.body);
      expect(claim).toMatchObject({
        product: 'sales',
        source: 'GRANT',
        grantedBy: ada.staffId,
        revokedAt: null,
      });
      const by = { actor_type: 'staff', actor_id: ada.staffId };
      expect(await trailRows('audit_events', claim.id)).toEqual([by]);
      expect(await trailRows('platform_audit_events', claim.id)).toEqual([by]);
    });

    it('answers a repeat with the same key from the store: one grant, one entry in each trail', async () => {
      const key = randomUUID();
      const body = grantBody();
      const first = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body,
        key,
      });
      const again = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body,
        key,
      });
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
      const listed = claimList.parse(
        (await asStaff(ada, 'get', onBusiness(ROUTES.claims))).body,
      );
      expect(
        listed.claims.filter((claim) => claim.source === 'GRANT'),
      ).toHaveLength(1);
      expect(await trailRows('audit_events', first.body.id)).toHaveLength(1);
      expect(
        await trailRows('platform_audit_events', first.body.id),
      ).toHaveLength(1);
    });

    it('keeps two staff members’ keys apart on the same business (ADR 0124)', async () => {
      const key = randomUUID();
      const body = grantBody();
      const first = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body,
        key,
      });
      // The same key and the same request from Bea run as Bea's own: a
      // second grant, never Ada's answer replayed.
      const second = await asStaff(bea, 'post', onBusiness(ROUTES.grants), {
        body,
        key,
      });
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.body.id).not.toBe(first.body.id);
      expect(second.body.grantedBy).toBe(bea.staffId);
    });

    it('takes a grant back, and keeps it in the history', async () => {
      const made = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body: grantBody(),
        key: randomUUID(),
      });
      const taken = await asStaff(
        ada,
        'delete',
        onBusiness(ROUTES.grant, { claimId: made.body.id }),
        { key: randomUUID() },
      );
      expect(taken.status).toBe(200);
      expect(claimView.parse(taken.body)).toMatchObject({
        id: made.body.id,
        revokedBy: ada.staffId,
      });
      expect(taken.body.revokedAt).not.toBeNull();
      expect(await trailRows('audit_events', made.body.id)).toHaveLength(2);
    });

    it('refuses to take back what is not a grant of the business', async () => {
      const taken = await asStaff(
        ada,
        'delete',
        onBusiness(ROUTES.grant, { claimId: randomUUID() }),
        { key: randomUUID() },
      );
      expect(taken.status).toBe(404);
    });

    it('needs an Idempotency-Key to grant', async () => {
      const made = await asStaff(ada, 'post', onBusiness(ROUTES.grants), {
        body: grantBody(),
      });
      expect(made.status).toBe(400);
    });
  });

  describe('who may', () => {
    it('lets a staff member who may only look see the claims, and nothing more', async () => {
      const viewer = {
        staffId: randomUUID(),
        permissions: [STAFF_PERMISSIONS.viewClaims],
      };
      expect(
        (await asStaff(viewer, 'get', onBusiness(ROUTES.claims))).status,
      ).toBe(200);
      const made = await asStaff(viewer, 'post', onBusiness(ROUTES.grants), {
        body: grantBody(),
        key: randomUUID(),
      });
      expect(made.status).toBe(403);
    });

    it('refuses a member of the business: only staff tokens reach these routes', async () => {
      const token = await server.gateway.userToken({
        audience: 'core',
        userId: owner,
        sessionId: randomUUID(),
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        permissions: [],
      });
      const asked = await http()
        .get(onBusiness(ROUTES.claims))
        .set('Authorization', `Bearer ${token}`);
      expect(asked.status).toBe(403);
    });

    it('refuses a business the tenant does not have, and writes nothing (404)', async () => {
      const before = await server.schema.admin.query(
        `select (select count(*) from ${server.schema.name}.entitlement_claims)::int as claims,
                (select count(*) from ${server.schema.name}.audit_events)::int as entries`,
      );
      for (const path of [
        // A real business under another tenant's id.
        { tenantId: randomUUID(), businessId: scope.businessId },
        // No business at all.
        { tenantId: randomUUID(), businessId: randomUUID() },
      ]) {
        const made = await asStaff(ada, 'post', at(ROUTES.grants, path), {
          body: grantBody(),
          key: randomUUID(),
        });
        expect(made.status).toBe(404);
        expect(made.body.code).toBe('TENANCY_BUSINESS_NOT_FOUND');
        expect(
          (await asStaff(ada, 'get', at(ROUTES.claims, path))).status,
        ).toBe(404);
      }
      const after = await server.schema.admin.query(
        `select (select count(*) from ${server.schema.name}.entitlement_claims)::int as claims,
                (select count(*) from ${server.schema.name}.audit_events)::int as entries`,
      );
      expect(after.rows).toEqual(before.rows);
    });

    it('refuses an id that is not one', async () => {
      const listed = await asStaff(
        ada,
        'get',
        at(ROUTES.claims, { tenantId: 'nope', businessId: scope.businessId }),
      );
      expect(listed.status).toBe(400);
    });
  });

  describe('prices', () => {
    it('publishes a book, then moves the business to it from a date, and a repeat is answered from the store', async () => {
      const published = await asStaff(ada, 'post', ROUTES.priceBooks, {
        body: { ...CM_BOOK, id: `cm-v2-${randomUUID()}`, version: 2 },
        key: randomUUID(),
      });
      expect(published.status).toBe(201);
      const book = publishedPriceBook.parse(published.body);
      expect(book).toMatchObject({ country: 'CM', version: 2 });

      const from = new Date(Date.now() + 60 * DAY).toISOString();
      const key = randomUUID();
      const moved = await asStaff(ada, 'post', onBusiness(ROUTES.priceMoves), {
        body: { priceBookId: book.id, from },
        key,
      });
      expect(moved.status).toBe(201);
      expect(
        billingChangeView.parse(moved.body).subscription.atRenewal
          .newPricesFrom,
      ).toBe(from);
      const again = await asStaff(ada, 'post', onBusiness(ROUTES.priceMoves), {
        body: { priceBookId: book.id, from },
        key,
      });
      expect(again.body).toEqual(moved.body);

      const { rows } = await server.schema.admin.query(
        `select actor_type, actor_id from ${server.schema.name}.audit_events
          where business_id = $1 and entity_type = 'core.subscription'
            and details->>'change' = 'move_prices'`,
        [scope.businessId],
      );
      expect(rows).toEqual([{ actor_type: 'staff', actor_id: ada.staffId }]);
      expect(await trailRows('platform_audit_events', book.id)).toEqual([
        { actor_type: 'staff', actor_id: ada.staffId },
      ]);
    });
  });

  describe('HK’s policy', () => {
    it('is read, changed at the version read, and refused at a stale one', async () => {
      const read = entitlementPolicyView.parse(
        (await asStaff(ada, 'get', ROUTES.policy)).body,
      );
      const changed = await asStaff(ada, 'put', ROUTES.policy, {
        body: { graceDays: 9, readOnlyDays: 30, version: read.version },
        key: randomUUID(),
      });
      expect(changed.status).toBe(200);
      expect(entitlementPolicyView.parse(changed.body)).toEqual({
        graceDays: 9,
        readOnlyDays: 30,
        version: read.version + 1,
      });
      const stale = await asStaff(ada, 'put', ROUTES.policy, {
        body: { graceDays: 8, readOnlyDays: 30, version: read.version },
        key: randomUUID(),
      });
      expect(stale.status).toBe(409);
    });
  });
});
