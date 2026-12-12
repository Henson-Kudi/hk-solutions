import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_ROLE_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  businessRoles,
  roleView,
  signedUp,
  type RoleView,
} from '@hk/contracts/core-api';
import { ALL_PERMISSIONS } from '@hk/contracts/permissions';
import {
  giveFakePasskey,
  type FakePasskeyDevice,
} from '@hk/core/identity/application';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The roles of a business over HTTP (ADR 0096), as the gateway forwards a
 * request of a member: seeing them, making one, changing one after a
 * step-up, and deleting one. Core's real services on a real PostgreSQL.
 * Needs HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

interface Member {
  userId: string;
  sessionId: string;
  device: FakePasskeyDevice;
}
interface Shop {
  owner: Member;
  tenantId: string;
  businessId: string;
}

describeWithPostgres('the roles of a business', () => {
  let server: TestServer;
  let shop: Shop;
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const scopeOf = ({ tenantId, businessId }: Shop) => ({
    tenantId,
    businessId,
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

  /** An account with a verified phone number and a passkey. */
  const person = async (): Promise<Member> => {
    people += 1;
    const phone = `+2376000050${String(people).padStart(2, '0')}`;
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
    return {
      userId,
      sessionId: randomUUID(),
      device: await giveFakePasskey(server.parts.core.passkeys, userId),
    };
  };

  const open = async (name: string): Promise<Shop> => {
    const owner = await person();
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name,
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    return { owner, tenantId: business.tenantId, businessId: business.id };
  };

  /** Someone with a role of their own in the shop, allowing just this. */
  const memberWith = async (permissions: string[]): Promise<Member> => {
    const who = await person();
    const { access } = server.parts.core;
    const acting = { scope: scopeOf(shop), actorUserId: shop.owner.userId };
    const role = await access.createRole({
      ...acting,
      name: `Role ${randomUUID().slice(0, 8)}`,
      permissions,
    });
    await access.addMember({
      ...acting,
      userId: who.userId,
      roleId: role.id,
    });
    return who;
  };

  /** A request in the shop, as the gateway forwards it once admitted. */
  const send = async (
    who: Member,
    method: 'get' | 'post' | 'patch' | 'delete',
    route: string,
    options: {
      body?: object;
      key?: string | null;
      stepUp?: string;
      permissions?: readonly string[];
    } = {},
  ) => {
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who.userId,
          ...scopeOf(shop),
          sessionId: who.sessionId,
          permissions: options.permissions ?? ['roles:view', 'roles:manage'],
        })}`,
      );
    const key = options.key === undefined ? randomUUID() : options.key;
    if (key !== null && method !== 'get') call.set('Idempotency-Key', key);
    if (options.stepUp) call.set(STEP_UP_TOKEN_HEADER, options.stepUp);
    return options.body === undefined ? call : call.send(options.body);
  };

  const pathOf = (roleId: string) =>
    CORE_ROLE_ROUTES.role.replace(':roleId', roleId);

  const personAuth = async (who: Member): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: who.userId,
      sessionId: who.sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const changeOf = (roleId: string, body: object, key: string) => ({
    action: 'core.roles.update',
    params: { roleId },
    body,
    idempotencyKey: key,
    businessId: shop.businessId,
  });

  /** Confirms the change with the member's passkey, and makes it. */
  const change = async (who: Member, roleId: string, body: object) => {
    const key = randomUUID();
    const stepUp = await stepUpToken(server, await personAuth(who), {
      ...changeOf(roleId, body, key),
      device: who.device,
    });
    return send(who, 'patch', pathOf(roleId), { body, key, stepUp });
  };

  const rolesOf = async (who: Member): Promise<RoleView[]> => {
    const answer = await send(who, 'get', CORE_ROLE_ROUTES.roles);
    expect(answer.status).toBe(200);
    return businessRoles.parse(answer.body).roles;
  };

  const create = async (
    who: Member,
    name: string,
    permissions: string[] = ['invoices:view'],
  ): Promise<RoleView> => {
    const answer = await send(who, 'post', CORE_ROLE_ROUTES.roles, {
      body: { name, permissions },
    });
    expect(answer.status).toBe(201);
    return roleView.parse(answer.body);
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    shop = await open('Bea Boutique');
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('are listed with what each really allows: the owner, everything', async () => {
    const roles = await rolesOf(shop.owner);
    const owner = roles.find(({ key }) => key === 'owner');
    expect(owner?.permissions).toEqual([...ALL_PERMISSIONS]);
    expect(owner?.requiresStrongFactor).toBe(true);
    expect(roles.filter(({ key }) => key !== null)).toHaveLength(8);
    const cashier = roles.find(({ key }) => key === 'cashier');
    expect(cashier?.permissions).not.toContain('roles:manage');
  });

  it('are shown to a member who may see them, and changed by none who may not', async () => {
    const viewer = { permissions: ['roles:view'] };
    const who = await memberWith(['roles:view']);
    const seen = await send(who, 'get', CORE_ROLE_ROUTES.roles, viewer);
    expect(seen.status).toBe(200);
    const body = { name: 'Mine', permissions: [] };
    const [anyRole] = await rolesOf(shop.owner);
    for (const answer of [
      await send(who, 'get', CORE_ROLE_ROUTES.roles, { permissions: [] }),
      await send(who, 'post', CORE_ROLE_ROUTES.roles, { ...viewer, body }),
      await send(who, 'patch', pathOf(anyRole?.id ?? ''), { ...viewer, body }),
      await send(who, 'delete', pathOf(anyRole?.id ?? ''), viewer),
    ]) {
      expect(answer.status).toBe(403);
    }
    // A token that says more than the role does changes nothing.
    const lying = await send(who, 'post', CORE_ROLE_ROUTES.roles, { body });
    expect(lying.status).toBe(403);
  });

  it('are made without a step-up, once for a key', async () => {
    const body = {
      name: 'Night till',
      permissions: ['invoices:view'],
      requiresStrongFactor: true,
    };
    const key = randomUUID();
    const first = await send(shop.owner, 'post', CORE_ROLE_ROUTES.roles, {
      body,
      key,
    });
    const again = await send(shop.owner, 'post', CORE_ROLE_ROUTES.roles, {
      body,
      key,
    });
    expect(first.status).toBe(201);
    expect(roleView.parse(first.body)).toMatchObject({ ...body, key: null });
    expect(again.body).toEqual(first.body);
    const named = (await rolesOf(shop.owner)).filter(
      ({ name }) => name === body.name,
    );
    expect(named).toHaveLength(1);

    const noKey = await send(shop.owner, 'post', CORE_ROLE_ROUTES.roles, {
      body: { ...body, name: 'Day till' },
      key: null,
    });
    expect(noKey.status).toBe(400);
  });

  it('are refused with a name in use, a permission that does not exist, or more than their maker holds', async () => {
    const make = (who: Member, body: object) =>
      send(who, 'post', CORE_ROLE_ROUTES.roles, { body });
    const taken = await make(shop.owner, { name: 'cashier', permissions: [] });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(IDENTITY_ERRORS.ROLE_NAME_TAKEN);

    const unknown = await make(shop.owner, {
      name: 'Odd',
      permissions: ['everything:do'],
    });
    expect(unknown.body.code).toBe(IDENTITY_ERRORS.ROLE_PERMISSION_UNKNOWN);

    const lead = await memberWith(['roles:view', 'roles:manage']);
    const more = await make(lead, {
      name: 'Above me',
      permissions: ['members:remove'],
    });
    expect(more.status).toBe(403);
  });

  it('are changed only after a step-up for that very change', async () => {
    const role = await create(shop.owner, 'Stock helper');
    const other = await create(shop.owner, 'Yard helper');
    const body = { name: 'Stock lead', permissions: ['roles:view'] };
    const key = randomUUID();

    const bare = await send(shop.owner, 'patch', pathOf(role.id), {
      body,
      key,
    });
    expect(bare.status).toBe(403);
    expect(bare.body).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
      details: { action: 'core.roles.update' },
    });

    const auth = await personAuth(shop.owner);
    const started = await startStepUp(
      server,
      auth,
      changeOf(role.id, body, randomUUID()),
    );
    expect(started.summary).toBe(
      'Change the role “Stock helper” in Bea Boutique: rename it “Stock lead”; allow roles:view; no longer allow invoices:view',
    );

    const stepUp = await stepUpToken(server, auth, {
      ...changeOf(role.id, body, key),
      device: shop.owner.device,
    });
    // Neither more permissions nor another role than was confirmed.
    for (const [roleId, sent] of [
      [role.id, { ...body, permissions: ['roles:view', 'roles:manage'] }],
      [other.id, body],
    ] as const) {
      const refused = await send(shop.owner, 'patch', pathOf(roleId), {
        body: sent,
        key,
        stepUp,
      });
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe(STEP_UP_REFUSALS.INVALID);
    }
    expect(await rolesOf(shop.owner)).toEqual(
      expect.arrayContaining([role, other]),
    );

    const changed = await send(shop.owner, 'patch', pathOf(role.id), {
      body,
      key,
      stepUp,
    });
    expect(changed.status).toBe(200);
    expect(roleView.parse(changed.body)).toEqual({ ...role, ...body });
    expect(await rolesOf(shop.owner)).toContainEqual({ ...role, ...body });
  });

  it('write each change, and the step-up behind it, to the trail of the business', async () => {
    const role = await create(shop.owner, 'Trail helper');
    const answer = await change(shop.owner, role.id, {
      permissions: ['roles:view'],
    });
    expect(answer.status).toBe(200);

    const { rows } = await server.schema.admin.query(
      `select action, entity_id, details from ${server.schema.name}.audit_events
       where business_id = $1 and entity_type in ('core.step_up', 'core.role')
       order by sequence desc limit 3`,
      [shop.businessId],
    );
    const [updated, approved, begun] = rows;
    expect(updated).toMatchObject({
      action: 'update',
      entity_id: role.id,
      details: { stepUpId: approved.entity_id },
    });
    expect(approved).toMatchObject({
      action: 'approve',
      details: { action: 'core.roles.update', factor: 'passkey' },
    });
    expect(begun).toMatchObject({
      action: 'create',
      entity_id: approved.entity_id,
    });
  });

  it('cannot be confirmed by a member who may not change them, nor changed when they allow more', async () => {
    const strong = await create(shop.owner, 'Strong', ['members:remove']);
    const viewer = await memberWith(['roles:view']);
    await expect(
      startStepUp(
        server,
        await personAuth(viewer),
        changeOf(strong.id, { permissions: [] }, randomUUID()),
      ),
    ).rejects.toThrow(IDENTITY_ERRORS.STEP_UP_FORBIDDEN);

    // May change roles, but not one that allows more than they may do.
    const lead = await memberWith(['roles:view', 'roles:manage']);
    const refused = await change(lead, strong.id, { permissions: [] });
    expect(refused.status).toBe(403);
    expect(await rolesOf(shop.owner)).toContainEqual(strong);
  });

  it('never change for the owner, even confirmed', async () => {
    const owner = (await rolesOf(shop.owner)).find(
      ({ key }) => key === 'owner',
    );
    const answer = await change(shop.owner, owner?.id ?? '', {
      permissions: [],
    });
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe(IDENTITY_ERRORS.ROLE_LOCKED);
  });

  it('are deleted only when nobody has them', async () => {
    const role = await create(shop.owner, 'Passing helper');
    const who = await person();
    const { access } = server.parts.core;
    const member = await access.addMember({
      scope: scopeOf(shop),
      actorUserId: shop.owner.userId,
      userId: who.userId,
      roleId: role.id,
    });
    const remove = () => send(shop.owner, 'delete', pathOf(role.id));
    const inUse = await remove();
    expect(inUse.status).toBe(409);
    expect(inUse.body.code).toBe(IDENTITY_ERRORS.ROLE_IN_USE);

    await access.removeMember({
      scope: scopeOf(shop),
      actorUserId: shop.owner.userId,
      membershipId: member.id,
    });
    expect((await remove()).status).toBe(204);
    expect((await rolesOf(shop.owner)).map(({ id }) => id)).not.toContain(
      role.id,
    );
  });

  it('of another business are not there', async () => {
    const elsewhere = await open('Other Boutique');
    const [theirs] = await server.parts.core.access.listRoles({
      scope: scopeOf(elsewhere),
      actorUserId: elsewhere.owner.userId,
    });
    const id = theirs?.id ?? '';
    // Nor is its name given away while confirming.
    const started = await startStepUp(
      server,
      await personAuth(shop.owner),
      changeOf(id, { name: 'Mine now' }, randomUUID()),
    );
    expect(started.summary).toBe('Change a role of this business');
    const changed = await change(shop.owner, id, { name: 'Mine now' });
    expect(changed.status).toBe(404);
    expect((await send(shop.owner, 'delete', pathOf(id))).status).toBe(404);
  });
});
