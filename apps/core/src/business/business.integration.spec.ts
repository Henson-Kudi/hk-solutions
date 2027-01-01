import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BRANCH_ROUTES,
  CORE_BUSINESS_ROUTES,
  CORE_COUNTRY_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  HOME_FOCUSES,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  businessView,
  myAccess,
  countries,
  detailsView,
  signedUp,
  type BusinessView,
} from '@hk/contracts/core-api';
import {
  giveFakePasskey,
  type FakePasskeyDevice,
} from '@hk/core/identity/application';
import {
  HOME_FOCUSES as DOMAIN_HOME_FOCUSES,
  IDENTITY_ERRORS,
} from '@hk/core/identity/domain';
import { TENANCY_ERRORS } from '@hk/core/tenancy/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * A business itself over HTTP (ADR 0099), as the gateway forwards each
 * request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const NIU = 'M012345678901A';
const NEW_NIU = 'M012345678901B';
const ACTION = 'core.business.change_legal_details';
const {
  business: BUSINESS,
  legalDetails: LEGAL,
  access: ACCESS,
} = CORE_BUSINESS_ROUTES;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

interface Person {
  userId: string;
  sessionId: string;
  device: FakePasskeyDevice;
}

describeWithPostgres('a business', () => {
  let server: TestServer;
  let owner: Person;
  let cashier: Person;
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
    const phone = `+2376000053${String(people).padStart(2, '0')}`;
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
    who: Person,
    method: 'get' | 'patch' | 'put',
    route: string,
    options: {
      body?: object;
      key?: string;
      stepUp?: string;
      permissions?: string[];
    } = {},
  ) => {
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who.userId,
          ...scope,
          sessionId: who.sessionId,
          permissions: options.permissions ?? ['business:update'],
        })}`,
      );
    if (method === 'patch') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    if (options.stepUp) call.set(STEP_UP_TOKEN_HEADER, options.stepUp);
    return options.body === undefined ? call : call.send(options.body);
  };

  const view = async (who: Person = owner): Promise<BusinessView> => {
    const answer = await send(who, 'get', BUSINESS, { permissions: [] });
    expect(answer.status).toBe(200);
    return businessView.parse(answer.body);
  };

  /** The legal details changed, with a step-up for exactly that. */
  const changeLegal = async (body: object) => {
    const key = randomUUID();
    const stepUp = await stepUpToken(server, await personAuth(owner), {
      action: ACTION,
      businessId: scope.businessId,
      body,
      idempotencyKey: key,
      device: owner.device,
    });
    return send(owner, 'patch', LEGAL, { body, key, stepUp });
  };

  const trail = async () =>
    (
      await server.schema.admin.query(
        `select action, entity_type, entity_id, details
           from ${server.schema.name}.audit_events
          where business_id = $1 order by sequence`,
        [scope.businessId],
      )
    ).rows;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    cashier = await person('Cy Example');
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    // Their own person each time: one may own only so many accounts.
    owner = await person('Ada Example');
    const { core } = server.parts;
    const { business } = await core.onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: NIU, tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
  }, 60_000);

  /** Open to its members, with a cashier in it. */
  const open = async () => {
    const { access, businesses } = server.parts.core;
    const actor = { userId: owner.userId, isOwner: true, permissions: [] };
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor, step });
    }
    const acting = { scope, actorUserId: owner.userId };
    const role = (await access.listRoles(acting)).find(
      ({ key }) => key === 'cashier',
    );
    await access.addMember({
      ...acting,
      userId: cashier.userId,
      roleId: role?.id ?? '',
    });
  };

  it('is seen whole by its owner, and without its ID numbers by a member', async () => {
    expect(await view()).toMatchObject({
      id: scope.businessId,
      name: 'Ada Boutique',
      country: 'CM',
      currency: 'XAF',
      status: 'SETUP',
      registration: { niu: NIU, tax_regime: 'real' },
      hiddenFields: [],
      registrationMissing: [],
    });
    await open();
    const seen = await view(cashier);
    expect(seen).toMatchObject({
      name: 'Ada Boutique',
      registration: { tax_regime: 'real' },
      hiddenFields: ['niu'],
      // It has its NIU, though this member is not shown it.
      registrationMissing: [],
    });
    expect(JSON.stringify(seen)).not.toContain(NIU);
  });

  describe('what a person may do in it (ADR 0135)', () => {
    const accessOf = async (who: Person) => {
      // The token's permissions are not what is answered: the membership is.
      const answer = await send(who, 'get', ACCESS, { permissions: [] });
      expect(answer.status).toBe(200);
      return myAccess.parse(answer.body);
    };

    it('tells the owner they may do everything, in every branch', async () => {
      const mine = await accessOf(owner);
      expect(mine).toMatchObject({
        businessId: scope.businessId,
        isOwner: true,
        roleKey: 'owner',
        branchIds: null,
      });
      expect(mine.permissions).toContain('business:update');
      expect(mine.permissions).toContain('members:invite');
    });

    it('tells a cashier what their role grants, and no more', async () => {
      await open();
      const theirs = await accessOf(cashier);
      expect(theirs).toMatchObject({ isOwner: false, roleKey: 'cashier' });
      expect(theirs.permissions).not.toContain('business:update');
      expect(theirs.permissions).not.toContain('members:invite');
      const { access } = server.parts.core;
      expect(theirs.permissions).toEqual(
        (
          await access.authorize({
            userId: cashier.userId,
            businessId: scope.businessId,
          })
        ).permissions,
      );
    });

    it('is refused to someone who is not in it', async () => {
      const stranger = await person('Di Example');
      const answer = await send(stranger, 'get', ACCESS);
      expect(answer.status).toBe(403);
      expect(answer.body.code).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    });
  });

  describe('what the person’s Home is arranged around (ADR 0140)', () => {
    const HOME_FOCUS = CORE_BUSINESS_ROUTES.homeFocus;
    const focusOf = async (who: Person) => {
      const answer = await send(who, 'get', ACCESS, { permissions: [] });
      expect(answer.status).toBe(200);
      return myAccess.parse(answer.body).homeFocus;
    };

    it('offers the same choices as the rule behind it', () => {
      expect([...HOME_FOCUSES]).toEqual([...DOMAIN_HOME_FOCUSES]);
    });

    it('is nothing until said, then what each member said for themselves', async () => {
      await open();
      expect(await focusOf(owner)).toBeNull();
      const said = await send(owner, 'put', HOME_FOCUS, {
        body: { focus: 'accountant' },
        permissions: [],
      });
      expect(said.status).toBe(204);
      expect(await focusOf(owner)).toBe('accountant');

      const theirs = await send(cashier, 'put', HOME_FOCUS, {
        body: { focus: 'manager' },
        permissions: [],
      });
      expect(theirs.status).toBe(204);
      expect(await focusOf(cashier)).toBe('manager');
      expect(await focusOf(owner)).toBe('accountant');
    });

    it('refuses what is not one of the choices', async () => {
      const answer = await send(owner, 'put', HOME_FOCUS, {
        body: { focus: 'boss' },
      });
      expect(answer.status).toBe(400);
      expect(await focusOf(owner)).toBeNull();
    });

    it('is refused to someone who is not in it', async () => {
      const stranger = await person('Di Example');
      const answer = await send(stranger, 'put', HOME_FOCUS, {
        body: { focus: 'owner' },
      });
      expect(answer.status).toBe(403);
    });
  });

  it('is not shown to someone who is not in it', async () => {
    const stranger = await person('Di Example');
    const answer = await send(stranger, 'get', BUSINESS);
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
  });

  it('changes its everyday details, and fixes some once it is open', async () => {
    const body = { name: 'Ada Stores', fiscalYearStartMonth: 7 };
    expect((await send(owner, 'patch', BUSINESS, { body })).status).toBe(204);
    expect(await view()).toMatchObject(body);

    await open();
    const late = await send(owner, 'patch', BUSINESS, {
      body: { fiscalYearStartMonth: 1 },
    });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe(TENANCY_ERRORS.FIELD_LOCKED);
  });

  it('needs the permission, from the token and from the role', async () => {
    await open();
    const body = { name: 'Cy Boutique' };
    for (const [who, permissions] of [
      [owner, []],
      [cashier, ['business:update']],
    ] as const) {
      const answer = await send(who, 'patch', BUSINESS, {
        body,
        permissions: [...permissions],
      });
      expect(answer.status).toBe(403);
    }
    expect((await view()).name).toBe('Ada Boutique');
  });

  it('changes its legal details only after a step-up for that very change', async () => {
    const body = { legalName: 'Ada Example SARL' };
    const without = await send(owner, 'patch', LEGAL, { body });
    expect(without.status).toBe(403);
    expect(without.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);
    // Nor through the route that asks for none.
    expect((await send(owner, 'patch', BUSINESS, { body })).status).toBe(400);

    const key = randomUUID();
    const stepUp = await stepUpToken(server, await personAuth(owner), {
      action: ACTION,
      businessId: scope.businessId,
      body,
      idempotencyKey: key,
      device: owner.device,
    });
    const other = await send(owner, 'patch', LEGAL, {
      body: { legalName: 'Mallory SARL' },
      key,
      stepUp,
    });
    expect(other.status).toBe(403);
    expect(other.body.code).toBe(STEP_UP_REFUSALS.INVALID);
    expect((await view()).legalName).toBeNull();

    const changed = await send(owner, 'patch', LEGAL, { body, key, stepUp });
    expect(changed.status).toBe(204);
    expect((await view()).legalName).toBe('Ada Example SARL');
  });

  it('says what will change before it is confirmed, never a number', async () => {
    const started = await startStepUp(server, await personAuth(owner), {
      action: ACTION,
      businessId: scope.businessId,
      body: {
        legalName: 'Ada Example SARL',
        registration: { niu: NEW_NIU, tax_regime: 'real' },
      },
      idempotencyKey: randomUUID(),
    });
    expect(started.summary).toMatch(
      /^Change the legal details of Ada Boutique: legal name “Ada Example SARL”; new values for .*NIU/,
    );
    expect(started.summary).not.toContain(NEW_NIU);
  });

  it('refuses a registration number the country does not accept, without quoting it', async () => {
    const answer = await changeLegal({
      registration: { niu: 'nonsense', tax_regime: 'real' },
    });
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe(TENANCY_ERRORS.REGISTRATION_INVALID);
    expect(JSON.stringify(answer.body)).not.toContain('nonsense');
    expect((await view()).registration['niu']).toBe(NIU);
  });

  it('writes every change in the trail of the business, with its step-up and no number', async () => {
    await send(owner, 'patch', BUSINESS, { body: { name: 'Ada Stores' } });
    const changed = await changeLegal({
      registration: { niu: NEW_NIU, tax_regime: 'real' },
    });
    expect(changed.status).toBe(204);
    expect((await view()).registration['niu']).toBe(NEW_NIU);

    const rows = await trail();
    const ours = rows.filter((row) => row.entity_type === 'core.business');
    expect(ours).toEqual([
      expect.objectContaining({
        action: 'create',
        entity_id: scope.businessId,
      }),
      expect.objectContaining({
        action: 'update',
        details: { fields: ['name'] },
      }),
      expect.objectContaining({
        action: 'update',
        details: { fields: ['registration'], stepUpId: expect.any(String) },
      }),
    ]);
    const proved = rows.find(
      (row) => row.entity_id === ours[2]?.details.stepUpId,
    );
    expect(proved).toBeDefined();
    expect(JSON.stringify(rows)).not.toMatch(/M012345678901/);
  });

  it('tells a person what each country asks, before they have a business', async () => {
    const newcomer = await person('Eve Example');
    const answer = await http()
      .get(CORE_COUNTRY_ROUTES.countries)
      .set('Authorization', await personAuth(newcomer));
    expect(answer.status).toBe(200);
    const list = countries.parse(answer.body).countries;
    expect(list.map(({ code }) => code).sort()).toEqual(['AE', 'CM']);
    const cameroon = list.find(({ code }) => code === 'CM');
    expect(cameroon?.legalForms.map(({ key }) => key)).toContain('sarl');
    expect(
      cameroon?.registrationFields.find(({ key }) => key === 'niu'),
    ).toMatchObject({ sensitive: true, kind: 'text' });
    // How to ask for an address there (ADR 0114).
    const parts = cameroon?.addressFormat.lines.flat() ?? [];
    expect(parts.map(({ part }) => part)).not.toContain('postalCode');
    expect(parts.find(({ part }) => part === 'city')?.required).toBe(true);
    expect(parts.find(({ part }) => part === 'region')?.options).toHaveLength(
      10,
    );
    const uae = list.find(({ code }) => code === 'AE');
    expect(uae?.addressFormat.prefill).toEqual({ region: 'emirate' });
  });

  describe('its details (ADR 0115)', () => {
    const DETAILS = CORE_BUSINESS_ROUTES.details;
    const branchDetails = (branchId: string) =>
      CORE_BRANCH_ROUTES.details.replace(':branchId', branchId);
    const ADDRESS = {
      line1: 'Rue Example 12',
      area: 'Akwa',
      poBox: '1234',
      city: 'Douala',
      region: 'littoral',
    };

    const mainBranch = async (): Promise<string> => {
      const answer = await send(owner, 'get', CORE_BRANCH_ROUTES.branches);
      expect(answer.status).toBe(200);
      const found = (
        answer.body as { branches: { id: string; isMain: boolean }[] }
      ).branches.find(({ isMain }) => isMain);
      return found?.id ?? '';
    };

    it('are filled in by the business and shown by a branch until it has its own', async () => {
      const before = await send(owner, 'get', DETAILS, { permissions: [] });
      expect(before.status).toBe(200);
      expect(detailsView.parse(before.body).values.address).toBeNull();

      const filled = await send(owner, 'patch', DETAILS, {
        body: {
          address: ADDRESS,
          phone: '677 00 00 01',
          email: 'shop@example.com',
          website: 'example.com',
          hours: { mon: [{ opens: '08:00', closes: '17:00' }] },
        },
      });
      expect(filled.status).toBe(200);
      expect(detailsView.parse(filled.body).values).toEqual({
        address: ADDRESS,
        phone: '+237677000001',
        email: 'shop@example.com',
        website: 'https://example.com',
        hours: { mon: [{ opens: '08:00', closes: '17:00' }] },
      });

      const branch = branchDetails(await mainBranch());
      const inherited = detailsView.parse(
        (await send(owner, 'get', branch, { permissions: [] })).body,
      );
      expect(inherited.values.phone).toBe('+237677000001');
      expect(inherited.sources.phone).toBe('business');

      const own = await send(owner, 'patch', branch, {
        body: { phone: '+237 677 00 00 02', address: { city: 'Yaoundé' } },
      });
      expect(own.status).toBe(200);
      expect(detailsView.parse(own.body)).toMatchObject({
        values: {
          phone: '+237677000002',
          address: { city: 'Yaoundé' },
          email: 'shop@example.com',
        },
        sources: { phone: 'branch', address: 'branch', email: 'business' },
      });
      // The business's own are unchanged.
      expect(
        detailsView.parse(
          (await send(owner, 'get', DETAILS, { permissions: [] })).body,
        ).values.phone,
      ).toBe('+237677000001');
    });

    it('refuses what the country or the branch cannot have, without quoting it', async () => {
      const unknown = await send(owner, 'patch', DETAILS, {
        body: { address: { city: 'Douala', postalCode: '98765' } },
      });
      expect(unknown.status).toBe(422);
      expect(unknown.body.code).toBe('ADDRESS_PART_UNKNOWN');
      expect(JSON.stringify(unknown.body)).not.toContain('98765');

      const phone = await send(owner, 'patch', DETAILS, {
        body: { phone: '999 99 99 99' },
      });
      expect(phone.status).toBe(422);
      expect(phone.body.code).toBe(TENANCY_ERRORS.DETAILS_INVALID);
      expect(JSON.stringify(phone.body)).not.toContain('999');

      const email = await send(
        owner,
        'patch',
        branchDetails(await mainBranch()),
        {
          body: { email: 'branch@example.com' },
        },
      );
      // Not a field a branch's request has at all.
      expect(email.status).toBe(400);
    });

    it('are seen by every member and changed only with the permission', async () => {
      await open();
      expect(
        (await send(cashier, 'get', DETAILS, { permissions: [] })).status,
      ).toBe(200);
      const refused = await send(cashier, 'patch', DETAILS, {
        body: { phone: '677000003' },
      });
      expect(refused.status).toBe(403);
      const noPermission = await send(owner, 'patch', DETAILS, {
        body: { phone: '677000003' },
        permissions: [],
      });
      expect(noPermission.status).toBe(403);
    });

    it('write each change in the trail by field, never the value', async () => {
      await send(owner, 'patch', DETAILS, {
        body: { phone: '677000004', email: 'shop@example.com' },
      });
      const rows = (await trail()).filter(
        (row) => row.entity_type === 'core.setting',
      );
      expect(rows).toEqual([
        expect.objectContaining({
          action: 'update',
          entity_id: 'core.details',
          details: {
            key: 'core.details',
            branchId: null,
            fields: ['email', 'phone'],
          },
        }),
      ]);
      expect(JSON.stringify(rows)).not.toContain('677000004');
      expect(JSON.stringify(rows)).not.toContain('example.com');
    });
  });
});
