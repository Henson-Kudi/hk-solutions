import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_INVITE_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  inviteAccepted,
  invitePreview,
  inviteResult,
  myBusinesses,
  sessionTokens,
  waitingInvites,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * Inviting people into a business over HTTP (ADR 0084), as the gateway
 * forwards each kind of request: a user token for the business's own
 * routes, a service token for the preview, a person token for accepting.
 * Core's real services, a real PostgreSQL, and a fake SMS sender. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, phone number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const LINK = 'https://app.example.com/invite#';

describeWithPostgres('invites', () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());

  const lastSms = (): string => server.sms.last()?.text ?? '';
  const lastCode = (): string => /\b(\d{6})\b/.exec(lastSms())?.[1] ?? '';
  /** The token after "#" in the link of the last text message. */
  const lastInviteToken = (): string => {
    const text = lastSms();
    expect(text).toContain(LINK);
    return /#(\S+)/.exec(text)?.[1] ?? '';
  };

  /** As the gateway forwards a request with no session. */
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

  const nextPhone = (): string => {
    people += 1;
    return `+2376000006${String(people).padStart(2, '0')}`;
  };

  /** Signs a person up with a phone number, verified, and signs them in. */
  const signedIn = async (phone = nextPhone()): Promise<SessionTokens> => {
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Bea Example',
      phone,
      password: PASSWORD,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCode(),
    });
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
    });
    expect(answer.status).toBe(200);
    return sessionTokens.parse(answer.body);
  };

  /** A request to /me, as the gateway forwards it for this session. */
  const asPerson = async (tokens: SessionTokens, route: string, body: object) =>
    http()
      .post(route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.personToken({
          audience: 'core',
          userId: tokens.userId,
          sessionId: tokens.sessionId,
          signedInAt: new Date().toISOString(),
          setupOnly: false,
        })}`,
      )
      .send(body);

  interface Shop {
    owner: SessionTokens;
    tenantId: string;
    businessId: string;
    cashierRoleId: string;
  }

  /** A business its owner has started, and the id of its cashier role. */
  const shop = async (name = 'Ada Boutique'): Promise<Shop> => {
    const owner = await signedIn();
    await giveFakePasskey(server.parts.core.passkeys, owner.userId);
    const made = await server.parts.core.onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name,
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    const scope = {
      tenantId: made.business.tenantId,
      businessId: made.business.id,
    };
    const roles = await server.parts.core.access.listRoles({
      scope,
      actorUserId: owner.userId,
    });
    const cashier = roles.find((role) => role.key === 'cashier');
    if (!cashier) throw new Error('the business has no cashier role');
    return { owner, ...scope, cashierRoleId: cashier.id };
  };

  /** A request in the business, as the gateway forwards it once admitted. */
  const inBusiness = async (
    business: Shop,
    method: 'get' | 'post' | 'delete',
    route: string,
    options: {
      body?: object;
      key?: string | null;
      permissions?: readonly string[];
      userId?: string;
    } = {},
  ) => {
    let call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: options.userId ?? business.owner.userId,
          tenantId: business.tenantId,
          businessId: business.businessId,
          sessionId: randomUUID(),
          permissions: options.permissions ?? [
            'members:invite',
            'members:view',
          ],
        })}`,
      );
    const key = options.key === undefined ? randomUUID() : options.key;
    if (key !== null && method !== 'get') {
      call = call.set('Idempotency-Key', key);
    }
    return options.body === undefined ? call : call.send(options.body);
  };

  const invite = (business: Shop, phone: string, key?: string) =>
    inBusiness(business, 'post', CORE_INVITE_ROUTES.invites, {
      body: { identifier: phone, roleId: business.cashierRoleId },
      key,
    });

  const resendRoute = (inviteId: string) =>
    CORE_INVITE_ROUTES.resend.replace(':inviteId', inviteId);
  const inviteRoute = (inviteId: string) =>
    CORE_INVITE_ROUTES.invite.replace(':inviteId', inviteId);

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sms.reset();
  });

  it('takes a person from the link to a member: invite, preview, sign up, accept', async () => {
    const business = await shop('Ada Boutique');
    const phone = nextPhone();

    const made = await invite(business, phone);
    expect(made.status).toBe(201);
    const result = inviteResult.parse(made.body);
    expect(result.invite).toMatchObject({
      identifier: { kind: 'phone', value: phone },
      roleId: business.cashierRoleId,
      status: 'pending',
      invitedBy: business.owner.userId,
    });
    expect(result.sent).toMatchObject({ kind: 'phone', channel: 'sms' });
    // Masked: never the whole number.
    expect(result.sent?.destination).not.toContain(phone.slice(4));
    const token = lastInviteToken();

    // Before signing in: what the link offers.
    const preview = await publicly(CORE_AUTH_ROUTES.previewInvite, { token });
    expect(preview.status).toBe(200);
    expect(invitePreview.parse(preview.body)).toMatchObject({
      businessName: 'Ada Boutique',
      role: { id: business.cashierRoleId },
      kind: 'phone',
    });

    // The person signs up with the number the invite was sent to.
    const invitee = await signedIn(phone);
    const accepted = await asPerson(invitee, CORE_ME_ROUTES.acceptInvite, {
      token,
    });
    expect(accepted.status).toBe(200);
    expect(inviteAccepted.parse(accepted.body)).toMatchObject({
      roleId: business.cashierRoleId,
      branchIds: null,
    });

    // No longer waiting, and the link works no more.
    const waiting = await inBusiness(
      business,
      'get',
      CORE_INVITE_ROUTES.invites,
    );
    expect(waitingInvites.parse(waiting.body).invites).toEqual([]);
    const again = await asPerson(invitee, CORE_ME_ROUTES.acceptInvite, {
      token,
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'IDENTITY_INVITE_INVALID' });

    // The business is theirs to enter once it opens; it is being set up,
    // so it is not listed for them yet (ADR 0082).
    const theirs = await http()
      .get(CORE_ME_ROUTES.businesses)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.personToken({
          audience: 'core',
          userId: invitee.userId,
          sessionId: invitee.sessionId,
          signedInAt: new Date().toISOString(),
          setupOnly: false,
        })}`,
      );
    expect(myBusinesses.parse(theirs.body).businesses).toEqual([]);
  });

  it('lists the waiting invites, newest first', async () => {
    const business = await shop();
    const first = nextPhone();
    const second = nextPhone();
    await invite(business, first);
    await invite(business, second);

    const answer = await inBusiness(
      business,
      'get',
      CORE_INVITE_ROUTES.invites,
    );

    expect(answer.status).toBe(200);
    expect(
      waitingInvites
        .parse(answer.body)
        .invites.map(({ identifier }) => identifier.value),
    ).toEqual([second, first]);
  });

  it('refuses to send again so soon, with how long to wait: 429 and Retry-After', async () => {
    const business = await shop();
    const made = inviteResult.parse((await invite(business, nextPhone())).body);
    server.sms.reset();

    const answer = await inBusiness(
      business,
      'post',
      resendRoute(made.invite.id),
      { body: {} },
    );

    expect(answer.status).toBe(429);
    expect(answer.body).toMatchObject({
      code: 'IDENTITY_INVITE_RESEND_TOO_SOON',
    });
    expect(Number(answer.headers['retry-after'])).toBeGreaterThan(0);
    expect(server.sms.last()).toBeUndefined();
  });

  it('cancels a waiting invite, and its link stops working', async () => {
    const business = await shop();
    const made = inviteResult.parse((await invite(business, nextPhone())).body);
    const token = lastInviteToken();

    const cancelled = await inBusiness(
      business,
      'delete',
      inviteRoute(made.invite.id),
    );

    expect(cancelled.status).toBe(204);
    const preview = await publicly(CORE_AUTH_ROUTES.previewInvite, { token });
    expect(preview.status).toBe(409);
    expect(preview.body).toMatchObject({ code: 'IDENTITY_INVITE_INVALID' });
  });

  it('sends one message for a request repeated with its key, and needs a key', async () => {
    const business = await shop();
    const phone = nextPhone();
    const key = randomUUID();

    const first = await invite(business, phone, key);
    const repeat = await invite(business, phone, key);

    expect(first.status).toBe(201);
    expect(repeat.status).toBe(201);
    expect(repeat.headers['idempotent-replayed']).toBe('true');
    expect(repeat.body).toEqual(first.body);
    // One invite message: the sign-up codes of the owner are not counted.
    expect(
      server.sms.sent.filter((sms) => sms.text.includes(LINK)),
    ).toHaveLength(1);

    const keyless = await inBusiness(
      business,
      'post',
      CORE_INVITE_ROUTES.invites,
      {
        body: { identifier: nextPhone(), roleId: business.cashierRoleId },
        key: null,
      },
    );
    expect(keyless.status).toBe(400);
  });

  it('lets only a member who may invite do it', async () => {
    const business = await shop();

    // The token says what the member may do: here, only look.
    const looking = await inBusiness(
      business,
      'post',
      CORE_INVITE_ROUTES.invites,
      {
        body: { identifier: nextPhone(), roleId: business.cashierRoleId },
        permissions: ['members:view'],
      },
    );
    expect(looking.status).toBe(403);

    // A token naming someone who is no member of the business: the use case
    // checks the role as it stands, whatever the token says.
    const stranger = await signedIn();
    const outsider = await inBusiness(
      business,
      'post',
      CORE_INVITE_ROUTES.invites,
      {
        body: { identifier: nextPhone(), roleId: business.cashierRoleId },
        userId: stranger.userId,
      },
    );
    expect(outsider.status).toBe(403);
    expect(server.sms.sent.filter((sms) => sms.text.includes(LINK))).toEqual(
      [],
    );
  });

  it('is not reachable with a person token, nor the preview without the gateway', async () => {
    const business = await shop();
    const person = await asPerson(business.owner, CORE_INVITE_ROUTES.invites, {
      identifier: nextPhone(),
      roleId: business.cashierRoleId,
    });
    expect(person.status).toBe(403);

    const bare = await http()
      .post(CORE_AUTH_ROUTES.previewInvite)
      .send({ token: 'anything' });
    expect(bare.status).toBe(401);
  });

  it('lets only the holder of the number it was sent to accept it', async () => {
    const business = await shop();
    await invite(business, nextPhone());
    const token = lastInviteToken();
    const someoneElse = await signedIn();

    const answer = await asPerson(someoneElse, CORE_ME_ROUTES.acceptInvite, {
      token,
    });

    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ code: 'IDENTITY_INVITE_NOT_FOR_YOU' });
  });
});
