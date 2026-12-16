import { randomUUID } from 'node:crypto';
import {
  CORE_AUDIT_ROUTES,
  CORE_AUTH_ROUTES,
  CORE_CONTACT_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  auditEventPage,
  signedUp,
  type AuditEventPage,
  type AuditEventView,
} from '@hk/contracts/core-api';
import {
  ACCOUNT_AUDIT_TENANT_ID,
  GENESIS_HASH,
  accountAuditScope,
  verifyChain,
  type AuditEvent,
  type AuditScope,
} from '@hk/core/audit/domain';
import { nodeSha256 } from '@hk/core/audit/infra-pg';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Reading the audit trails over HTTP (ADR 0108), as the gateway forwards
 * each request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-amber'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_AUDIT_ROUTES;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the audit trails', () => {
  let server: TestServer;
  let owner: Who;
  let scope: AuditScope;
  let main: string;
  let people = 0;

  interface Who {
    userId: string;
    sessionId: string;
    phone: string;
  }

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

  const person = async (name: string): Promise<Who> => {
    people += 1;
    const phone = `+2376000060${String(people).padStart(2, '0')}`;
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
    return { userId, sessionId: randomUUID(), phone };
  };

  /** A request in the business, as the gateway forwards it. */
  const inBusiness = async (
    method: 'get' | 'post',
    route: string,
    options: {
      who?: Who;
      in?: AuditScope;
      permissions?: string[];
      body?: object;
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
          ...(options.in ?? scope),
          sessionId: who.sessionId,
          permissions: options.permissions ?? ['audit:view', 'contacts:create'],
        })}`,
      );
    if (method === 'post') call.set('Idempotency-Key', randomUUID());
    return options.body === undefined ? call : call.send(options.body);
  };

  /** A request to /me, as the gateway forwards it for this session. */
  const asPerson = async (who: Who, route: string) =>
    http()
      .get(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.personToken({
          audience: 'core',
          userId: who.userId,
          sessionId: who.sessionId,
          signedInAt: new Date().toISOString(),
          setupOnly: false,
        })}`,
      );

  const page = (answer: request.Response): AuditEventPage => {
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    return auditEventPage.parse(answer.body);
  };

  /** Every page, following `next`, from `route` with `query`. */
  const allPages = async (
    read: (query: string) => Promise<request.Response>,
    order: 'asc' | 'desc',
    limit: number,
  ): Promise<{ events: AuditEventView[]; pages: number }> => {
    const events: AuditEventView[] = [];
    let pages = 0;
    let next: number | null = null;
    do {
      const cursor: string =
        next === null ? '' : `&${order === 'asc' ? 'after' : 'before'}=${next}`;
      const found = page(await read(`?order=${order}&limit=${limit}${cursor}`));
      events.push(...found.events);
      pages += 1;
      next = found.next;
    } while (next !== null && pages < 100);
    return { events, pages };
  };

  const acting = () => ({
    scope,
    actor: { userId: owner.userId, isOwner: true, permissions: [] },
  });

  const startBusiness = async (who: Who, name: string) => {
    const { onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: who.userId,
      country: 'CM',
      name,
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    return { tenantId: business.tenantId, businessId: business.id };
  };

  const member = async (
    key: string,
    branchIds: string[] | null = null,
  ): Promise<Who> => {
    const { access } = server.parts.core;
    const asOwner = { scope, actorUserId: owner.userId };
    const who = await person('Cy Example');
    const roles = await access.listRoles(asOwner);
    await access.addMember({
      ...asOwner,
      userId: who.userId,
      roleId: roles.find((role) => role.key === key)?.id ?? '',
      branchIds,
    });
    return who;
  };

  const addContact = async (name: string): Promise<string> => {
    const contactId = randomUUID();
    const answer = await inBusiness('post', CORE_CONTACT_ROUTES.contacts, {
      body: {
        contactId,
        fields: {
          kind: 'person',
          name,
          roles: ['customer'],
          phones: [{ number: '677000002', label: null, whatsapp: false }],
        },
      },
    });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return contactId;
  };

  /** Checks the events as an outside auditor would, from what the API gives. */
  const verified = (chainScope: AuditScope, events: AuditEventView[]) =>
    verifyChain(chainScope, events as AuditEvent[], nodeSha256);

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    scope = await startBusiness(owner, 'Ada Boutique');
    const { businesses, locations, onboarding } = server.parts.core;
    await onboarding.setUpBooks({ ...acting(), chart: { from: 'template' } });
    await businesses.completeSetupStep({ ...acting(), step: 'products' });
    main = (await locations.listBranches(acting()))[0]?.id ?? '';
  }, 60_000);

  it("gives the business's trail oldest first, page by page, whole and unbroken", async () => {
    const contactIds = [
      await addContact('Bea Example'),
      await addContact('Dee Example'),
      await addContact('Eli Example'),
    ];
    const read = (query: string) =>
      inBusiness('get', `${ROUTES.businessEvents}${query}`);
    const whole = page(await read('?limit=100'));
    expect(whole.next).toBeNull();
    const { events, pages } = await allPages(read, 'asc', 2);
    expect(events).toEqual(whole.events);
    expect(pages).toBe(Math.ceil(events.length / 2));
    expect(events.map((event) => event.sequence)).toEqual(
      events.map((_event, index) => index + 1),
    );
    expect(events[0]?.previousHash).toBe(GENESIS_HASH);
    expect(
      events.every(
        (event) =>
          event.tenantId === scope.tenantId &&
          event.businessId === scope.businessId,
      ),
    ).toBe(true);

    // The contacts are there, by id, and as the owner made them.
    const made = events.filter(
      (event) =>
        event.entityType === 'core.contact' && event.action === 'create',
    );
    expect(made.map((event) => event.entityId)).toEqual(contactIds);
    expect(made[0]?.actor).toEqual({ type: 'user', id: owner.userId });

    // What the API gives is enough to check the chain from outside.
    expect(verified(scope, events)).toMatchObject({
      ok: true,
      checked: events.length,
    });

    // No name or phone number of the contacts is in the trail.
    const text = JSON.stringify(events);
    for (const value of ['Bea Example', 'Dee Example', '677000002']) {
      expect(text).not.toContain(value);
    }
  });

  it('gives it newest first when asked, the same events the other way round', async () => {
    await addContact('Bea Example');
    await addContact('Dee Example');
    const read = (query: string) =>
      inBusiness('get', `${ROUTES.businessEvents}${query}`);
    const oldest = await allPages(read, 'asc', 100);
    const newest = await allPages(read, 'desc', 2);
    expect(newest.events).toEqual([...oldest.events].reverse());

    const first = page(await read('?order=desc&limit=1'));
    expect(first.events[0]?.sequence).toBe(oldest.events.length);
    const between = page(await read('?after=1&before=4'));
    expect(between.events.map((event) => event.sequence)).toEqual([2, 3]);
  });

  it('refuses a page it cannot read', async () => {
    for (const query of [
      '?order=sideways',
      '?limit=101',
      '?limit=0',
      '?after=0',
      '?after=5&before=5',
      '?entityType=core.contact',
    ]) {
      const answer = await inBusiness(
        'get',
        `${ROUTES.businessEvents}${query}`,
      );
      expect({ query, status: answer.status }).toEqual({ query, status: 400 });
    }
  });

  it('shows a business only its own trail', async () => {
    const mine = await addContact('Bea Example');
    const other = await person('Fay Example');
    const theirs = await startBusiness(other, 'Fay Traders');
    const answer = page(
      await inBusiness('get', `${ROUTES.businessEvents}?limit=100`, {
        who: other,
        in: theirs,
      }),
    );
    expect(answer.events.length).toBeGreaterThan(0);
    expect(
      answer.events.every((event) => event.businessId === theirs.businessId),
    ).toBe(true);
    expect(JSON.stringify(answer.events)).not.toContain(mine);
  });

  it('lets the roles given audit:view read it, and no one else', async () => {
    const route = `${ROUTES.businessEvents}?limit=1`;
    // The accountant has it by default.
    const accountant = await member('accountant');
    expect(
      (
        await inBusiness('get', route, {
          who: accountant,
          permissions: ['audit:view'],
        })
      ).status,
    ).toBe(200);

    // Without it in the token, the route refuses before the use case.
    expect(
      (
        await inBusiness('get', route, {
          who: accountant,
          permissions: ['reports:view'],
        })
      ).status,
    ).toBe(403);

    // A cashier does not have it: a token claiming it is not enough, as the
    // use case asks the membership as it stands.
    const cashier = await member('cashier');
    const refused = await inBusiness('get', route, {
      who: cashier,
      permissions: ['audit:view'],
    });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('AUDIT_ACCESS_DENIED');

    // Someone limited to a branch would see the others' events: refused.
    const limited = await member('accountant', [main]);
    expect(
      (
        await inBusiness('get', route, {
          who: limited,
          permissions: ['audit:view'],
        })
      ).status,
    ).toBe(403);
  });

  it("gives a person their own account trail, and nobody else's", async () => {
    const other = await person('Fay Example');
    const { events } = await allPages(
      (query) => asPerson(owner, `${ROUTES.myEvents}${query}`),
      'asc',
      2,
    );
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (event) =>
          event.tenantId === ACCOUNT_AUDIT_TENANT_ID &&
          event.businessId === owner.userId,
      ),
    ).toBe(true);
    expect(events.some((event) => event.entityType === 'core.user')).toBe(true);
    expect(verified(accountAuditScope(owner.userId), events)).toMatchObject({
      ok: true,
      checked: events.length,
    });
    const text = JSON.stringify(events);
    expect(text).not.toContain(other.userId);
    expect(text).not.toContain(owner.phone);

    const newest = page(
      await asPerson(owner, `${ROUTES.myEvents}?order=desc&limit=1`),
    );
    expect(newest.events[0]?.sequence).toBe(events.length);

    // A business's token does not reach it: /me is for the person, and a
    // token of another kind is refused as the wrong one.
    expect((await inBusiness('get', ROUTES.myEvents)).status).toBe(403);
  });
});
