import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_GATEWAY_ROUTES,
  CORE_INVITE_ROUTES,
  CORE_MEMBER_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  businessMembers,
  memberState,
  signInResult,
  signedUp,
  type MemberSummary,
} from '@hk/contracts/core-api';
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
 * The members of a business over HTTP (ADR 0097), as the gateway forwards a
 * request of a member. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const DOUALA = '018f0000-0000-7000-8000-00000000bb01';
const BUEA = '018f0000-0000-7000-8000-00000000bb02';

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

interface Person {
  userId: string;
  phone: string;
  sessionId: string;
  device: FakePasskeyDevice;
}
interface Member extends Person {
  memberId: string;
}

describeWithPostgres('the members of a business', () => {
  let server: TestServer;
  let owner: Person;
  let scope: { tenantId: string; businessId: string };
  let roleIds: Record<string, string>;
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const asService = async (wanted: string): Promise<string> =>
    `Bearer ${await server.gateway.serviceToken({
      audience: 'core',
      scopes: [wanted],
    })}`;
  const publicly = async (route: string, body: object) =>
    http()
      .post(route)
      .set('Authorization', await asService(GATEWAY_FORWARD_SCOPE))
      .send(body);

  /** An account with a verified phone number and a passkey. */
  const person = async (name: string): Promise<Person> => {
    people += 1;
    const phone = `+2376000051${String(people).padStart(2, '0')}`;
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
      phone,
      sessionId: randomUUID(),
      device: await giveFakePasskey(server.parts.core.passkeys, userId),
    };
  };

  const openBusiness = async (who: Person, name: string) => {
    const { business } = await server.parts.core.onboarding.startBusiness({
      userId: who.userId,
      country: 'CM',
      name,
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    return { tenantId: business.tenantId, businessId: business.id };
  };

  const acting = () => ({ scope, actorUserId: owner.userId });

  /** A new member, with a built-in role or one of their own. */
  const member = async (
    name: string,
    role: string | string[] = 'cashier',
    branchIds: string[] | null = null,
  ): Promise<Member> => {
    const who = await person(name);
    const { access } = server.parts.core;
    const roleId =
      typeof role === 'string'
        ? (roleIds[role] ?? '')
        : (
            await access.createRole({
              ...acting(),
              name: `Role ${randomUUID().slice(0, 8)}`,
              permissions: role,
            })
          ).id;
    const made = await access.addMember({
      ...acting(),
      userId: who.userId,
      roleId,
      branchIds,
    });
    return { ...who, memberId: made.id };
  };

  /** A request in the business, as the gateway forwards it once admitted. */
  const send = async (
    who: Person,
    method: 'get' | 'post' | 'put' | 'delete',
    route: string,
    options: {
      body?: object;
      key?: string;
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
          ...scope,
          sessionId: who.sessionId,
          permissions: options.permissions ?? [
            'members:view',
            'members:invite',
            'members:update',
            'members:remove',
          ],
        })}`,
      );
    if (method !== 'get') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    if (options.stepUp) call.set(STEP_UP_TOKEN_HEADER, options.stepUp);
    return options.body === undefined ? call : call.send(options.body);
  };

  const at = (route: string, memberId: string) =>
    route.replace(':memberId', memberId);

  const personAuth = async (who: Person): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: who.userId,
      sessionId: who.sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const roleChange = (memberId: string, roleId: string) => ({
    action: 'core.members.change_role',
    params: { memberId },
    body: { roleId },
    idempotencyKey: randomUUID(),
    businessId: scope.businessId,
  });
  const removal = (memberId: string) => ({
    action: 'core.members.remove',
    params: { memberId },
    idempotencyKey: randomUUID(),
    businessId: scope.businessId,
  });

  const changeRole = async (who: Person, memberId: string, roleId: string) => {
    const wanted = roleChange(memberId, roleId);
    return send(who, 'put', at(CORE_MEMBER_ROUTES.role, memberId), {
      body: wanted.body,
      key: wanted.idempotencyKey,
      stepUp: await stepUpToken(server, await personAuth(who), {
        ...wanted,
        device: who.device,
      }),
    });
  };
  const remove = async (who: Person, memberId: string) => {
    const wanted = removal(memberId);
    return send(who, 'delete', at(CORE_MEMBER_ROUTES.member, memberId), {
      key: wanted.idempotencyKey,
      stepUp: await stepUpToken(server, await personAuth(who), {
        ...wanted,
        device: who.device,
      }),
    });
  };
  const setBranches = (
    who: Person,
    memberId: string,
    branchIds: string[] | null,
  ) =>
    send(who, 'put', at(CORE_MEMBER_ROUTES.branches, memberId), {
      body: { branchIds },
    });

  const listed = async (memberId: string): Promise<MemberSummary | undefined> =>
    businessMembers
      .parse((await send(owner, 'get', CORE_MEMBER_ROUTES.members)).body)
      .members.find(({ id }) => id === memberId);

  /** Signs in, and answers the access token. */
  const signIn = async (who: Person): Promise<string> => {
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: who.phone,
      password: PASSWORD,
    });
    const result = signInResult.parse(answer.body);
    if (result.outcome !== 'signed_in') throw new Error('one step expected');
    return result.accessToken;
  };
  const sessionStatus = async (accessToken: string): Promise<number> =>
    (
      await http()
        .post(CORE_GATEWAY_ROUTES.authenticateSession)
        .set(
          'Authorization',
          await asService(GATEWAY_SCOPES.authenticateSession),
        )
        .send({ accessToken })
    ).status;

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    owner = await person('Bea Example');
    scope = await openBusiness(owner, 'Bea Boutique');
    roleIds = Object.fromEntries(
      (await server.parts.core.access.listRoles(acting())).map((role) => [
        role.key,
        role.id,
      ]),
    );
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('are listed with their name, role, branches and status', async () => {
    const cy = await member('Cy Example', 'cashier', [DOUALA]);
    expect(await listed(cy.memberId)).toEqual({
      id: cy.memberId,
      userId: cy.userId,
      name: 'Cy Example',
      role: { id: roleIds['cashier'], key: 'cashier', name: 'Cashier' },
      branchIds: [DOUALA],
      status: 'active',
      joinedAt: expect.any(String),
    });
  });

  it('are seen and changed only with the permission for it', async () => {
    const cy = await member('Cy Example');
    const viewer = await member('Vi Example', ['members:view']);
    const only = (...permissions: string[]) => ({ permissions });
    const all = CORE_MEMBER_ROUTES;
    // The owner's role allows it all, so these are refused by the token.
    const refused = [
      await send(owner, 'get', all.members, only()),
      await send(owner, 'put', at(all.role, cy.memberId), {
        ...only('members:view', 'members:remove'),
        body: { roleId: roleIds['viewer'] },
      }),
      await send(owner, 'put', at(all.branches, cy.memberId), {
        ...only('members:view', 'members:remove'),
        body: { branchIds: null },
      }),
      await send(
        owner,
        'post',
        at(all.suspend, cy.memberId),
        only('members:view', 'members:remove'),
      ),
      await send(
        owner,
        'post',
        at(all.reinstate, cy.memberId),
        only('members:view', 'members:remove'),
      ),
      await send(
        owner,
        'delete',
        at(all.member, cy.memberId),
        only('members:view', 'members:update'),
      ),
    ];
    for (const answer of refused) {
      expect(answer.status).toBe(403);
      // For the permission, before any step-up is asked for.
      expect(answer.body.code).not.toBe(STEP_UP_REFUSALS.REQUIRED);
    }
    // A token that says more than the role does changes nothing either.
    const lying = await send(viewer, 'post', at(all.suspend, cy.memberId));
    expect(lying.status).toBe(403);
    expect(lying.body.code).toBe(IDENTITY_ERRORS.ACCESS_DENIED);
    expect((await listed(cy.memberId))?.status).toBe('active');
    const seen = await send(viewer, 'get', all.members, only('members:view'));
    expect(seen.status).toBe(200);
  });

  it('get another role only after a step-up for it, and are signed out', async () => {
    const cy = await member('Cy Example');
    const token = await signIn(cy);
    expect(await sessionStatus(token)).toBe(200);
    const route = at(CORE_MEMBER_ROUTES.role, cy.memberId);
    const bare = await send(owner, 'put', route, {
      body: { roleId: roleIds['manager'] },
    });
    expect(bare.status).toBe(403);
    expect(bare.body).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
      details: { action: 'core.members.change_role' },
    });

    const auth = await personAuth(owner);
    const wanted = roleChange(cy.memberId, roleIds['storekeeper'] ?? '');
    const started = await startStepUp(server, auth, wanted);
    expect(started.summary).toBe(
      'Change the role of Cy Example in Bea Boutique from “Cashier” to “Storekeeper”: they will have to sign in again',
    );
    // Confirmed for one role, and sent for a greater one.
    const swapped = await send(owner, 'put', route, {
      body: { roleId: roleIds['manager'] },
      key: wanted.idempotencyKey,
      stepUp: await stepUpToken(server, auth, {
        ...wanted,
        device: owner.device,
      }),
    });
    expect(swapped.body.code).toBe(STEP_UP_REFUSALS.INVALID);
    expect(await sessionStatus(token)).toBe(200);

    const changed = await changeRole(
      owner,
      cy.memberId,
      roleIds['storekeeper'] ?? '',
    );
    expect(changed.status).toBe(200);
    expect(memberState.parse(changed.body)).toEqual({
      id: cy.memberId,
      roleId: roleIds['storekeeper'],
      branchIds: null,
      status: 'active',
    });
    expect(await sessionStatus(token)).toBe(401);
  });

  it('are suspended at once, with no step-up, signed out, and let in again', async () => {
    const cy = await member('Cy Example');
    const token = await signIn(cy);
    const suspended = await send(
      owner,
      'post',
      at(CORE_MEMBER_ROUTES.suspend, cy.memberId),
    );
    expect(suspended.status).toBe(200);
    expect(memberState.parse(suspended.body).status).toBe('suspended');
    expect((await listed(cy.memberId))?.status).toBe('suspended');
    expect(await sessionStatus(token)).toBe(401);

    const back = await send(
      owner,
      'post',
      at(CORE_MEMBER_ROUTES.reinstate, cy.memberId),
    );
    expect(back.status).toBe(200);
    expect(memberState.parse(back.body).status).toBe('active');
  });

  it('are removed only after a step-up for it, and are then gone', async () => {
    const cy = await member('Cy Example');
    const other = await member('Di Example');
    const route = at(CORE_MEMBER_ROUTES.member, cy.memberId);
    const bare = await send(owner, 'delete', route);
    expect(bare.status).toBe(403);
    expect(bare.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);

    const auth = await personAuth(owner);
    const wanted = removal(other.memberId);
    expect((await startStepUp(server, auth, wanted)).summary).toBe(
      'Remove Di Example (Cashier) from Bea Boutique: they will no longer have access to it',
    );
    // Confirmed for someone else.
    const swapped = await send(owner, 'delete', route, {
      key: wanted.idempotencyKey,
      stepUp: await stepUpToken(server, auth, {
        ...wanted,
        device: owner.device,
      }),
    });
    expect(swapped.body.code).toBe(STEP_UP_REFUSALS.INVALID);
    expect(await listed(cy.memberId)).toBeDefined();

    expect((await remove(owner, cy.memberId)).status).toBe(204);
    expect(await listed(cy.memberId)).toBeUndefined();
    const again = await remove(owner, cy.memberId);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe(IDENTITY_ERRORS.MEMBER_NOT_FOUND);
  });

  it('have each change, and the step-up behind it, in the trail of the business', async () => {
    const cy = await member('Cy Example');
    await changeRole(owner, cy.memberId, roleIds['viewer'] ?? '');
    await remove(owner, cy.memberId);
    const { rows } = await server.schema.admin.query(
      `select action, entity_type, entity_id, details
       from ${server.schema.name}.audit_events
       where business_id = $1 order by sequence desc limit 6`,
      [scope.businessId],
    );
    const [removed, removeProved, , changed, changeProved] = rows;
    expect(removed).toMatchObject({
      entity_type: 'core.membership',
      entity_id: cy.memberId,
      action: 'delete',
      details: { change: 'remove', stepUpId: removeProved.entity_id },
    });
    expect(changed).toMatchObject({
      entity_type: 'core.membership',
      action: 'update',
      details: { change: 'role', stepUpId: changeProved.entity_id },
    });
    for (const proved of [removeProved, changeProved]) {
      expect(proved).toMatchObject({
        entity_type: 'core.step_up',
        action: 'approve',
      });
    }
  });

  it('cannot be given branches their changer does not have, in person or by invite', async () => {
    const lead = await member(
      'Lu Example',
      ['members:view', 'members:invite', 'members:update'],
      [DOUALA],
    );
    const helper = await member('Hal Example', ['members:view'], [DOUALA]);
    for (const branchIds of [null, [BUEA], [BUEA, DOUALA]]) {
      const refused = await setBranches(lead, helper.memberId, branchIds);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe(IDENTITY_ERRORS.BRANCHES_EXCEED_OWN);
    }
    const role = (await listed(helper.memberId))?.role?.id;
    const invited = await send(lead, 'post', CORE_INVITE_ROUTES.invites, {
      body: { identifier: 'hal-two@example.com', roleId: role },
    });
    expect(invited.status).toBe(403);
    expect(invited.body.code).toBe(IDENTITY_ERRORS.BRANCHES_EXCEED_OWN);

    // The owner has every branch.
    const given = await setBranches(owner, helper.memberId, [BUEA]);
    expect(given.status).toBe(200);
    expect(memberState.parse(given.body).branchIds).toEqual([BUEA]);
    expect((await setBranches(owner, helper.memberId, [])).status).toBe(400);
  });

  it('cannot change themselves, the owner, or someone with more access', async () => {
    const lead = await member('Lu Example', [
      'members:view',
      'members:update',
      'members:remove',
    ]);
    const manager = await member('Mo Example', 'manager');
    const { members } = businessMembers.parse(
      (await send(owner, 'get', CORE_MEMBER_ROUTES.members)).body,
    );
    const ownersOwn = members.find(({ userId }) => userId === owner.userId);
    for (const [memberId, code] of [
      [lead.memberId, IDENTITY_ERRORS.SELF_CHANGE_FORBIDDEN],
      [ownersOwn?.id ?? '', IDENTITY_ERRORS.OWNER_PROTECTED],
      [manager.memberId, IDENTITY_ERRORS.PERMISSION_EXCEEDS_OWN],
    ] as const) {
      const answer = await send(
        lead,
        'post',
        at(CORE_MEMBER_ROUTES.suspend, memberId),
      );
      expect(answer.status).toBe(403);
      expect(answer.body.code).toBe(code);
      // Confirming it changes nothing.
      expect((await remove(lead, memberId)).body.code).toBe(code);
    }
    const promoted = await changeRole(
      owner,
      manager.memberId,
      roleIds['owner'] ?? '',
    );
    expect(promoted.status).toBe(403);
    expect(promoted.body.code).toBe(IDENTITY_ERRORS.OWNER_PROTECTED);
  });

  it('of another business are not there, nor named', async () => {
    const stranger = await person('Sky Example');
    const elsewhere = await openBusiness(stranger, 'Other Boutique');
    const [theirs] = await server.parts.core.access.listMembers({
      scope: elsewhere,
      actorUserId: stranger.userId,
    });
    const memberId = theirs?.id ?? '';
    const started = await startStepUp(
      server,
      await personAuth(owner),
      removal(memberId),
    );
    expect(started.summary).toBe(
      'Remove a member from this business: they will no longer have access to it',
    );
    expect((await remove(owner, memberId)).status).toBe(404);
    const suspended = await send(
      owner,
      'post',
      at(CORE_MEMBER_ROUTES.suspend, memberId),
    );
    expect(suspended.status).toBe(404);
  });
});
