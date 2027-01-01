import { randomUUID } from 'node:crypto';
import {
  CORE_STAFF_REGISTRATION_ROUTES,
  sharedRegistrationList,
} from '@hk/contracts/core-api';
import { PLATFORM_PERMISSIONS } from '@hk/contracts/permissions';
import { REGISTRATION_REVIEW_PERMISSION } from '@hk/core/tenancy/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * HK's staff review of ID numbers held in several accounts (ADR 0141), over
 * HTTP as the admin gateway forwards a staff member's request. Core's real
 * services on a real PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, id and number here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const NIU = 'M012345678901A';
const SHARED = CORE_STAFF_REGISTRATION_ROUTES.shared;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });

  it('names the permission the contracts list', () => {
    expect(PLATFORM_PERMISSIONS).toContain(REGISTRATION_REVIEW_PERMISSION);
  });
});

describeWithPostgres('ID numbers held in several accounts, for staff', () => {
  let server: TestServer;
  const reviewer = {
    staffId: randomUUID(),
    permissions: [REGISTRATION_REVIEW_PERMISSION],
  };

  const asStaff = async (who: { staffId: string; permissions: string[] }) =>
    request(server.app.getHttpServer())
      .get(SHARED)
      .set(
        'Authorization',
        `Bearer ${await server.adminGateway.staffToken({
          audience: 'core',
          staffId: who.staffId,
          sessionId: randomUUID(),
          permissions: who.permissions,
        })}`,
      );

  /** A business of a new account, with the registration given. */
  const start = (name: string, registration: Record<string, string>) =>
    server.parts.core.businesses.createBusiness({
      userId: randomUUID(),
      country: 'CM',
      name,
      legalForm: 'sarl',
      registration,
    });

  const fingerprints = async () =>
    (
      await server.schema.admin.query(
        `select field, fingerprint from ${server.schema.name}.registration_fingerprints`,
      )
    ).rows as { field: string; fingerprint: string }[];

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('names the businesses of two accounts holding one NIU, never the NIU', async () => {
    const ada = await start('Ada Boutique', { niu: NIU });
    // The same number, as another merchant typed it.
    const ben = await start('Ben Example', { niu: NIU.toLowerCase() });
    await start('Cy Example', { niu: 'M098765432109B' });

    const answer = await asStaff(reviewer);
    expect(answer.status).toBe(200);
    const { shared } = sharedRegistrationList.parse(answer.body);
    expect(shared).toEqual([
      {
        country: 'CM',
        field: 'niu',
        businesses: expect.arrayContaining([
          {
            tenantId: ada.tenant.id,
            businessId: ada.business.id,
            name: 'Ada Boutique',
          },
          {
            tenantId: ben.tenant.id,
            businessId: ben.business.id,
            name: 'Ben Example',
          },
        ]),
      },
    ]);
    expect(shared[0]?.businesses).toHaveLength(2);
    expect(JSON.stringify(answer.body)).not.toContain(NIU);

    // What the table keeps is the fingerprint, never the number.
    const rows = await fingerprints();
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(rows)).not.toContain(NIU);
    expect(JSON.stringify(rows)).not.toContain('M098765432109B');
  });

  it('finds again a business indexed by the backfill, as before the index', async () => {
    const old = await start('Di Example', { rccm: 'RC/DLA/2020/B/123' });
    await start('Ed Example', { rccm: 'RC/DLA/2020/B/123' });
    // As a business saved before the index: its lines are gone.
    await server.schema.admin.query(
      `delete from ${server.schema.name}.registration_fingerprints where business_id = $1`,
      [old.business.id],
    );
    const before = sharedRegistrationList.parse((await asStaff(reviewer)).body);
    expect(before.shared.some((line) => line.field === 'rccm')).toBe(false);

    const run = await server.parts.core.indexEveryRegistration();
    expect(run.missing).toBe(0);
    expect(run.indexed).toBeGreaterThanOrEqual(2);

    const after = sharedRegistrationList.parse((await asStaff(reviewer)).body);
    const rccm = after.shared.find((line) => line.field === 'rccm');
    expect(rccm?.businesses.map((item) => item.name)).toEqual(
      expect.arrayContaining(['Di Example', 'Ed Example']),
    );
  });

  it('is refused to staff without the permission (403)', async () => {
    const viewer = {
      staffId: randomUUID(),
      permissions: ['platform:tenants.view'],
    };
    expect((await asStaff(viewer)).status).toBe(403);
  });
});
