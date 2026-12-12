import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BRANCH_ROUTES,
  CORE_WAREHOUSE_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  branchList,
  branchView,
  signedUp,
  warehouseList,
  warehouseView,
  type BranchView,
  type WarehouseView,
} from '@hk/contracts/core-api';
import { giveFakePasskey } from '@hk/core/identity/application';
import { TENANCY_ERRORS } from '@hk/core/tenancy/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Branches and warehouses over HTTP (ADR 0100), as the gateway forwards
 * each request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const { branches: BRANCHES } = CORE_BRANCH_ROUTES;
const { warehouses: WAREHOUSES } = CORE_WAREHOUSE_ROUTES;
const ALL = ['branches:manage', 'warehouses:manage'];

const at = (route: string, id: string): string =>
  route.replace(/:(branchId|warehouseId)/, id);

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('branches and warehouses', () => {
  let server: TestServer;
  let owner: string;
  let scope: { tenantId: string; businessId: string };
  let main: BranchView;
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
    const phone = `+2376000054${String(people).padStart(2, '0')}`;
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

  const send = async (
    who: string,
    method: 'get' | 'post' | 'patch',
    route: string,
    body?: object,
    options: { permissions?: string[]; key?: string } = {},
  ) => {
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who,
          ...scope,
          sessionId: randomUUID(),
          permissions: options.permissions ?? ALL,
        })}`,
      );
    if (method !== 'get') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    return body === undefined ? call : call.send(body);
  };

  const branch = async (name: string, code: string): Promise<BranchView> => {
    const answer = await send(owner, 'post', BRANCHES, { name, code });
    expect(answer.status).toBe(201);
    return branchView.parse(answer.body);
  };
  const warehouse = async (
    branchId: string,
    name: string,
    code: string,
  ): Promise<WarehouseView> => {
    const body = { branchId, name, code };
    const answer = await send(owner, 'post', WAREHOUSES, body);
    expect(answer.status).toBe(201);
    return warehouseView.parse(answer.body);
  };
  const branchCodes = async (query = '', who = owner): Promise<string[]> => {
    const answer = await send(who, 'get', `${BRANCHES}${query}`);
    expect(answer.status).toBe(200);
    return branchList
      .parse(answer.body)
      .branches.map(({ code }) => code)
      .sort();
  };
  const warehouseCodes = async (query = '', who = owner): Promise<string[]> => {
    const answer = await send(who, 'get', `${WAREHOUSES}${query}`);
    expect(answer.status).toBe(200);
    return warehouseList
      .parse(answer.body)
      .warehouses.map(({ code }) => code)
      .sort();
  };

  /** Someone in the business with a role, limited to some branches or not. */
  const member = async (
    role: string | string[],
    branchIds: string[] | null = null,
  ): Promise<string> => {
    const { access } = server.parts.core;
    const acting = { scope, actorUserId: owner };
    const userId = await person('Cy Example');
    const roleId =
      typeof role === 'string'
        ? (await access.listRoles(acting)).find(({ key }) => key === role)?.id
        : (
            await access.createRole({
              ...acting,
              name: `Role ${randomUUID().slice(0, 8)}`,
              permissions: role,
            })
          ).id;
    await access.addMember({
      ...acting,
      userId,
      roleId: roleId ?? '',
      branchIds,
    });
    return userId;
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    const { businesses, onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: owner,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    const actor = { userId: owner, isOwner: true, permissions: [] };
    for (const step of ['chart', 'products']) {
      await businesses.completeSetupStep({ scope, actor, step });
    }
    const list = branchList.parse((await send(owner, 'get', BRANCHES)).body);
    main = list.branches[0] as BranchView;
  }, 60_000);

  it('starts with the main branch, which cannot be archived', async () => {
    expect(main).toMatchObject({ code: 'MAIN', isMain: true });
    const answer = await send(
      owner,
      'post',
      at(CORE_BRANCH_ROUTES.archive, main.id),
    );
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe(TENANCY_ERRORS.BRANCH_MAIN_PROTECTED);
  });

  it('opens, renames, archives and restores a branch', async () => {
    const made = await branch('Douala', 'dla');
    expect(made).toMatchObject({
      name: 'Douala',
      code: 'DLA',
      isMain: false,
      status: 'active',
    });
    const renamed = await send(
      owner,
      'patch',
      at(CORE_BRANCH_ROUTES.branch, made.id),
      { name: 'Akwa' },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'Akwa', code: 'DLA' });

    const archived = await send(
      owner,
      'post',
      at(CORE_BRANCH_ROUTES.archive, made.id),
    );
    expect(archived.body).toMatchObject({ status: 'archived' });
    expect(await branchCodes()).toEqual(['MAIN']);
    expect(await branchCodes('?includeArchived=true')).toEqual(['DLA', 'MAIN']);

    const restored = await send(
      owner,
      'post',
      at(CORE_BRANCH_ROUTES.restore, made.id),
    );
    expect(restored.body).toMatchObject({ status: 'active' });
    expect(await branchCodes()).toEqual(['DLA', 'MAIN']);
  });

  it('opens one branch for a key, and none with a code taken or not a code', async () => {
    const key = randomUUID();
    const body = { name: 'Douala', code: 'DLA' };
    const first = await send(owner, 'post', BRANCHES, body, { key });
    const again = await send(owner, 'post', BRANCHES, body, { key });
    expect(first.status).toBe(201);
    expect(again.body).toEqual(first.body);

    const taken = await send(owner, 'post', BRANCHES, {
      name: 'Other',
      code: 'dla',
    });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(TENANCY_ERRORS.BRANCH_CODE_TAKEN);
    const wrong = await send(owner, 'post', BRANCHES, {
      name: 'Other',
      code: 'D-1',
    });
    expect(wrong.status).toBe(422);
    expect(await branchCodes()).toEqual(['DLA', 'MAIN']);
  });

  it('keeps warehouses in their branch, which closes after them', async () => {
    const douala = await branch('Douala', 'DLA');
    const depot = await warehouse(douala.id, 'Depot', 'DEP');
    await warehouse(main.id, 'Back room', 'BACK');
    expect(await warehouseCodes()).toEqual(['BACK', 'DEP']);
    expect(await warehouseCodes(`?branchId=${douala.id}`)).toEqual(['DEP']);

    const renamed = await send(
      owner,
      'patch',
      at(CORE_WAREHOUSE_ROUTES.warehouse, depot.id),
      { code: 'DEP2' },
    );
    expect(renamed.body).toMatchObject({ code: 'DEP2', branchId: douala.id });

    const close = () =>
      send(owner, 'post', at(CORE_BRANCH_ROUTES.archive, douala.id));
    const early = await close();
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(TENANCY_ERRORS.BRANCH_HAS_WAREHOUSES);
    const archived = await send(
      owner,
      'post',
      at(CORE_WAREHOUSE_ROUTES.archive, depot.id),
    );
    expect(archived.body).toMatchObject({ status: 'archived' });
    expect(await warehouseCodes()).toEqual(['BACK']);
    expect(await warehouseCodes('?includeArchived=true')).toEqual([
      'BACK',
      'DEP2',
    ]);
    expect((await close()).status).toBe(200);

    // Not back into a closed branch.
    const restore = () =>
      send(owner, 'post', at(CORE_WAREHOUSE_ROUTES.restore, depot.id));
    expect((await restore()).status).toBe(404);
    await send(owner, 'post', at(CORE_BRANCH_ROUTES.restore, douala.id));
    expect((await restore()).body).toMatchObject({ status: 'active' });
  });

  it('shows a member only their own branches, and lets them act on no other', async () => {
    const douala = await branch('Douala', 'DLA');
    const theirs = await warehouse(douala.id, 'Depot', 'DEP');
    const other = await warehouse(main.id, 'Back room', 'BACK');
    const who = await member(ALL, [douala.id]);

    expect(await branchCodes('?includeArchived=true', who)).toEqual(['DLA']);
    expect(await warehouseCodes('', who)).toEqual(['DEP']);
    expect(await warehouseCodes(`?branchId=${main.id}`, who)).toEqual([]);

    const rename = (route: string, id: string, name: string) =>
      send(who, 'patch', at(route, id), { name });
    const { branch: BRANCH } = CORE_BRANCH_ROUTES;
    const { warehouse: WAREHOUSE } = CORE_WAREHOUSE_ROUTES;
    expect((await rename(BRANCH, douala.id, 'Akwa')).status).toBe(200);
    expect((await rename(WAREHOUSE, theirs.id, 'Stores')).status).toBe(200);
    expect((await rename(BRANCH, main.id, 'Mine')).status).toBe(404);
    expect((await rename(WAREHOUSE, other.id, 'Mine')).status).toBe(404);
    const into = await send(who, 'post', WAREHOUSES, {
      branchId: main.id,
      name: 'Mine',
      code: 'MINE',
    });
    expect(into.status).toBe(404);
  });

  it('needs the permission, from the token and from the role', async () => {
    const cashier = await member('cashier');
    const requests: [string, 'post' | 'patch', string, object | undefined][] = [
      ['branches', 'post', BRANCHES, { name: 'Mine', code: 'MINE' }],
      [
        'branches',
        'patch',
        at(CORE_BRANCH_ROUTES.branch, main.id),
        { name: 'Mine' },
      ],
      ['branches', 'post', at(CORE_BRANCH_ROUTES.archive, main.id), undefined],
      ['branches', 'post', at(CORE_BRANCH_ROUTES.restore, main.id), undefined],
      [
        'warehouses',
        'post',
        WAREHOUSES,
        { branchId: main.id, name: 'Mine', code: 'MINE' },
      ],
    ];
    const depot = await warehouse(main.id, 'Depot', 'DEP');
    requests.push(
      [
        'warehouses',
        'patch',
        at(CORE_WAREHOUSE_ROUTES.warehouse, depot.id),
        { name: 'Mine' },
      ],
      [
        'warehouses',
        'post',
        at(CORE_WAREHOUSE_ROUTES.archive, depot.id),
        undefined,
      ],
      [
        'warehouses',
        'post',
        at(CORE_WAREHOUSE_ROUTES.restore, depot.id),
        undefined,
      ],
    );
    for (const [kind, method, route, body] of requests) {
      // The role no longer allows it, whatever the token says.
      expect((await send(cashier, method, route, body)).status).toBe(403);
      // The token does not say it: the other permission is no help.
      const permissions = ALL.filter((one) => !one.startsWith(kind));
      const answer = await send(owner, method, route, body, { permissions });
      expect(answer.status).toBe(403);
      expect(answer.body.code).not.toBe(TENANCY_ERRORS.BRANCH_MAIN_PROTECTED);
    }
    expect(await branchCodes()).toEqual(['MAIN']);
    expect(await warehouseCodes()).toEqual(['DEP']);
  });

  it('does not reach another business, and refuses a query it does not know', async () => {
    const depot = await warehouse(main.id, 'Depot', 'DEP');
    const [theirMain, theirScope] = [main, scope];
    const stranger = await person('Di Example');
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId: stranger,
      country: 'CM',
      name: 'Di Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901B', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    for (const route of [
      at(CORE_BRANCH_ROUTES.branch, theirMain.id),
      at(CORE_WAREHOUSE_ROUTES.warehouse, depot.id),
    ]) {
      const answer = await send(stranger, 'patch', route, { name: 'Mine' });
      expect(answer.status).toBe(404);
    }
    scope = theirScope;
    expect((await send(stranger, 'get', BRANCHES)).status).toBe(403);
    for (const wrong of [`${BRANCHES}?all=1`, `${WAREHOUSES}?branchId=x`]) {
      expect((await send(owner, 'get', wrong)).status).toBe(400);
    }
  });

  it('writes each change in the trail of the business', async () => {
    const douala = await branch('Douala', 'DLA');
    const depot = await warehouse(douala.id, 'Depot', 'DEP');
    await send(owner, 'post', at(CORE_WAREHOUSE_ROUTES.archive, depot.id));
    const { rows } = await server.schema.admin.query(
      `select action, entity_type, entity_id, details
         from ${server.schema.name}.audit_events
        where business_id = $1 and entity_type = any($2) order by sequence`,
      [scope.businessId, ['core.branch', 'core.warehouse']],
    );
    expect(rows).toEqual([
      {
        action: 'create',
        entity_type: 'core.branch',
        entity_id: douala.id,
        details: { code: 'DLA' },
      },
      {
        action: 'create',
        entity_type: 'core.warehouse',
        entity_id: depot.id,
        details: { branchId: douala.id, code: 'DEP' },
      },
      {
        action: 'update',
        entity_type: 'core.warehouse',
        entity_id: depot.id,
        details: { change: 'archive' },
      },
    ]);
  });
});
