import { randomUUID } from 'node:crypto';
import {
  CORE_STAFF_BILLING_ROUTES,
  TAX_STANDING_KIND_VALUES,
  taxStandingList,
  taxStandingView,
} from '@hk/contracts/core-api';
import { TAX_STANDING_PERMISSIONS } from '@hk/core/billing/application';
import {
  TAX_STANDING_ERRORS,
  TAX_STANDING_KINDS,
} from '@hk/core/billing/domain';
import { IDEMPOTENCY_KEY_HEADER } from '@hk/platform/idempotency';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * HK's own standing for tax in each country, over HTTP as the admin gateway
 * forwards a staff member's request (ADR 0127). Core's real services on a
 * real PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every id and tax number here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const NIU = 'M099912345678Z';
const DAY = 86_400_000;
const route = (country: string) =>
  CORE_STAFF_BILLING_ROUTES.taxStandings.replace(':country', country);

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });

  it('offers the kinds the billing domain knows, no more and no fewer', () => {
    expect([...TAX_STANDING_KIND_VALUES]).toEqual([...TAX_STANDING_KINDS]);
  });
});

describeWithPostgres('HK’s tax standings, set by staff', () => {
  let server: TestServer;
  const ada = {
    staffId: randomUUID(),
    permissions: [TAX_STANDING_PERMISSIONS.manage],
  };

  const asStaff = async (
    who: { staffId: string; permissions: string[] },
    method: 'get' | 'post',
    path: string,
    options: { body?: object; key?: string } = {},
  ) => {
    let sent = request(server.app.getHttpServer())
      [method](path)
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

  const standingRows = async (country: string) =>
    (
      await server.schema.admin.query(
        `select kind, tax_number from ${server.schema.name}.billing_tax_standings
          where country = $1 order by valid_from`,
        [country],
      )
    ).rows;

  const trailOf = async (entityId: string) =>
    (
      await server.schema.admin.query(
        `select actor_type, actor_id, details::text as details
           from ${server.schema.name}.platform_audit_events
          where entity_id = $1`,
        [entityId],
      )
    ).rows;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('has none for a country until one is set: HK charges no tax there', async () => {
    const read = await asStaff(ada, 'get', route('AE'));

    expect(read.status).toBe(200);
    expect(taxStandingList.parse(read.body)).toEqual({ standings: [] });
  });

  it('sets one, keeps it, and records it in the platform trail without HK’s tax number', async () => {
    const set = await asStaff(ada, 'post', route('CM'), {
      key: randomUUID(),
      body: { kind: 'registered', taxNumber: NIU.toLowerCase() },
    });

    expect(set.status).toBe(201);
    const standing = taxStandingView.parse(set.body);
    expect(standing).toMatchObject({
      country: 'CM',
      kind: 'registered',
      // The pack's canonical form.
      taxNumber: NIU,
      setBy: ada.staffId,
    });
    const read = await asStaff(ada, 'get', route('CM'));
    expect(taxStandingList.parse(read.body).standings).toEqual([standing]);

    const trail = await trailOf(standing.id);
    expect(trail).toEqual([
      {
        actor_type: 'staff',
        actor_id: ada.staffId,
        details: expect.any(String),
      },
    ]);
    expect(JSON.parse(trail[0].details)).toEqual({
      country: 'CM',
      kind: 'registered',
      from: standing.from,
    });
    expect(trail[0].details).not.toContain(NIU);
  });

  it('answers a repeat with the same key from the store, and keeps one standing', async () => {
    const key = randomUUID();
    const body = {
      kind: 'by_customer',
      taxNumber: NIU,
      from: new Date(Date.now() + 40 * DAY).toISOString(),
    };

    const first = await asStaff(ada, 'post', route('CM'), { key, body });
    const again = await asStaff(ada, 'post', route('CM'), { key, body });

    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body).toEqual(first.body);
    expect(await trailOf(first.body.id)).toHaveLength(1);
  });

  it('keeps every standing: a later one follows, and the first is unchanged', async () => {
    const from = new Date(Date.now() + 90 * DAY).toISOString();
    const later = await asStaff(ada, 'post', route('CM'), {
      key: randomUUID(),
      body: { kind: 'not_liable', from },
    });

    expect(later.status).toBe(201);
    expect((await standingRows('CM')).map((row) => row.kind)).toEqual([
      'registered',
      'by_customer',
      'not_liable',
    ]);
  });

  it('refuses a second standing of a country from the same instant', async () => {
    const body = {
      kind: 'reverse_charge',
      from: new Date(Date.now() + 200 * DAY).toISOString(),
    };
    const first = await asStaff(ada, 'post', route('AE'), {
      key: randomUUID(),
      body,
    });
    const second = await asStaff(ada, 'post', route('AE'), {
      key: randomUUID(),
      body,
    });

    expect([first.status, second.status]).toEqual([201, 409]);
    expect(second.body.code).toBe(TAX_STANDING_ERRORS.EXISTS);
  });

  describe('what is refused', () => {
    it('a staff member without the permission, to read or to set (403)', async () => {
      const viewer = {
        staffId: randomUUID(),
        permissions: ['platform:tenants.view'],
      };
      const read = await asStaff(viewer, 'get', route('CM'));
      const set = await asStaff(viewer, 'post', route('CM'), {
        key: randomUUID(),
        body: { kind: 'not_liable' },
      });

      expect([read.status, set.status]).toEqual([403, 403]);
    });

    it('a country this deployment does not serve (404), and one not written as a code (400)', async () => {
      const unknown = await asStaff(ada, 'post', route('FR'), {
        key: randomUUID(),
        body: { kind: 'not_liable' },
      });
      const lower = await asStaff(ada, 'get', route('cm'));

      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe(TAX_STANDING_ERRORS.COUNTRY_NOT_SERVED);
      expect(lower.status).toBe(400);
    });

    it('a number the country does not take, without quoting it, and a start in the past (422)', async () => {
      const badNumber = await asStaff(ada, 'post', route('CM'), {
        key: randomUUID(),
        body: { kind: 'registered', taxNumber: 'M0000BAD' },
      });
      const past = await asStaff(ada, 'post', route('CM'), {
        key: randomUUID(),
        body: { kind: 'not_liable', from: '2020-01-01T00:00:00.000Z' },
      });

      expect([badNumber.status, past.status]).toEqual([422, 422]);
      expect(badNumber.body.code).toBe(TAX_STANDING_ERRORS.FIELD_INVALID);
      expect(JSON.stringify(badNumber.body)).not.toContain('M0000BAD');
      expect(past.body.details).toMatchObject({
        field: 'from',
        reason: 'in_the_past',
      });
    });

    it('a write without an Idempotency-Key (400), and a kind it does not know (400)', async () => {
      const noKey = await asStaff(ada, 'post', route('CM'), {
        body: { kind: 'not_liable' },
      });
      const exempt = await asStaff(ada, 'post', route('CM'), {
        key: randomUUID(),
        body: { kind: 'exempt' },
      });

      expect([noKey.status, exempt.status]).toEqual([400, 400]);
    });
  });
});
