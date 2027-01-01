import {
  CORE_AUTH_ROUTES,
  CORE_GATEWAY_ROUTES,
  CORE_ME_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  myBusinesses,
  mySessions,
  sessionTokens,
  sessionsEnded,
  type SessionTokens,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import request from 'supertest';
import { startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * A person's own account over HTTP (ADR 0081), as the gateway forwards it:
 * with a person token naming the person and the session. Core's real
 * services, a real PostgreSQL, and a fake SMS sender. Needs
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
const NEW_PASSWORD = 'Lantern58-amber'; // gitleaks:allow (made up for the tests)
const newId = createUuidV7Generator();

describeWithPostgres("a person's own account", () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());

  const lastCode = (): string =>
    /\b(\d{6})\b/.exec(server.sms.last()?.text ?? '')?.[1] ?? '';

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

  /** Whose session is this? As the gateway asks it. */
  const live = async (accessToken: string): Promise<boolean> => {
    const answer = await http()
      .post(CORE_GATEWAY_ROUTES.authenticateSession)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.serviceToken({
          audience: 'core',
          scopes: [GATEWAY_SCOPES.authenticateSession],
        })}`,
      )
      .send({ accessToken });
    return answer.status === 200;
  };

  /** The person token the gateway mints for a session it authenticated. */
  const personTokenFor = (tokens: SessionTokens) =>
    server.gateway.personToken({
      audience: 'core',
      userId: tokens.userId,
      sessionId: tokens.sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    });

  /** A request to /me, as the gateway forwards it for this session. */
  const asPerson = async (
    tokens: SessionTokens,
    method: 'get' | 'post' | 'put' | 'delete',
    route: string,
    body?: object,
  ) => {
    const sent = http()
      [method](route)
      .set('Authorization', `Bearer ${await personTokenFor(tokens)}`);
    return body === undefined ? sent : sent.send(body);
  };

  /** A person, verified, with a password unless told otherwise. */
  const person = async (password: string | null = PASSWORD) => {
    people += 1;
    const phone = `+2376000005${String(people).padStart(2, '0')}`;
    await publicly(CORE_AUTH_ROUTES.signUp, {
      name: 'Ada Example',
      phone,
      password,
    });
    await publicly(CORE_AUTH_ROUTES.verifyCode, {
      identifier: phone,
      code: lastCode(),
    });
    return phone;
  };

  const signIn = async (
    phone: string,
    deviceName: string,
  ): Promise<SessionTokens> => {
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: phone,
      password: PASSWORD,
      deviceName,
    });
    expect(answer.status).toBe(200);
    return sessionTokens.parse(answer.body);
  };

  /** Signs in with a code: for an account with no password. */
  const signInWithCode = async (phone: string): Promise<SessionTokens> => {
    await publicly(CORE_AUTH_ROUTES.requestSignInCode, { identifier: phone });
    const answer = await publicly(CORE_AUTH_ROUTES.signInWithCode, {
      identifier: phone,
      code: lastCode(),
    });
    expect(answer.status).toBe(200);
    return sessionTokens.parse(answer.body);
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
    // A price book, so that a business can choose its products.
    await server.parts.core.billing.publishPriceBook({
      staff: {
        staffId: newId(),
        permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
      },
      book: CM_BOOK,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sms.reset();
  });

  describe('sessions', () => {
    it('lists the live ones, this one marked', async () => {
      const phone = await person();
      const phoneSession = await signIn(phone, 'Ada’s phone');
      const laptop = await signIn(phone, 'Ada’s laptop');

      const answer = await asPerson(laptop, 'get', CORE_ME_ROUTES.sessions);

      expect(answer.status).toBe(200);
      const { sessions } = mySessions.parse(answer.body);
      const byDevice = (a: { deviceName: string | null }, b: typeof a) =>
        (a.deviceName ?? '').localeCompare(b.deviceName ?? '');
      expect(
        sessions
          .map(({ id, deviceName, current }) => ({ id, deviceName, current }))
          .sort(byDevice),
      ).toEqual(
        [
          // The one the sign-up's code started (ADR 0133), named by nobody.
          { id: expect.any(String), deviceName: null, current: false },
          {
            id: phoneSession.sessionId,
            deviceName: 'Ada’s phone',
            current: false,
          },
          { id: laptop.sessionId, deviceName: 'Ada’s laptop', current: true },
        ].sort(byDevice),
      );
    });

    it('signs this one out, and leaves the others', async () => {
      const phone = await person();
      const here = await signIn(phone, 'here');
      const there = await signIn(phone, 'there');

      const answer = await asPerson(here, 'post', CORE_ME_ROUTES.signOut);

      expect(answer.status).toBe(204);
      expect(await live(here.accessToken)).toBe(false);
      expect(await live(there.accessToken)).toBe(true);
    });

    it('signs every other one out, and keeps this one', async () => {
      const phone = await person();
      const here = await signIn(phone, 'here');
      const a = await signIn(phone, 'a');
      const b = await signIn(phone, 'b');

      const answer = await asPerson(here, 'post', CORE_ME_ROUTES.signOutOthers);

      expect(answer.status).toBe(200);
      // a, b and the one the sign-up's code started (ADR 0133).
      expect(sessionsEnded.parse(answer.body)).toEqual({ ended: 3 });
      expect(await live(here.accessToken)).toBe(true);
      expect(await live(a.accessToken)).toBe(false);
      expect(await live(b.accessToken)).toBe(false);
    });

    it('ends one chosen device', async () => {
      const phone = await person();
      const here = await signIn(phone, 'here');
      const lost = await signIn(phone, 'lost phone');

      const answer = await asPerson(
        here,
        'delete',
        CORE_ME_ROUTES.session.replace(':sessionId', lost.sessionId),
      );

      expect(answer.status).toBe(204);
      expect(await live(lost.accessToken)).toBe(false);
      expect(await live(here.accessToken)).toBe(true);
    });

    it('cannot end someone else’s session', async () => {
      const mine = await signIn(await person(), 'mine');
      const theirs = await signIn(await person(), 'theirs');

      const answer = await asPerson(
        mine,
        'delete',
        CORE_ME_ROUTES.session.replace(':sessionId', theirs.sessionId),
      );

      // The same answer as for one's own: nothing is learned.
      expect(answer.status).toBe(204);
      expect(await live(theirs.accessToken)).toBe(true);
    });

    it('refuses a session id that is not an id', async () => {
      const here = await signIn(await person(), 'here');

      const answer = await asPerson(
        here,
        'delete',
        CORE_ME_ROUTES.session.replace(':sessionId', 'all'),
      );

      expect(answer.status).toBe(400);
    });
  });

  describe('the password (a step-up action, ADR 0088)', () => {
    const CHANGE = 'core.password.change';
    let keys = 0;
    const newKey = (): string => `me-password-${(keys += 1)}`;

    /** PUT /me/password with only the new password, as a client sends it. */
    const changePassword = async (
      tokens: SessionTokens,
      key: string,
      token: string | null,
    ) => {
      const sent = http()
        .put(CORE_ME_ROUTES.password)
        .set('Authorization', `Bearer ${await personTokenFor(tokens)}`)
        .set('Idempotency-Key', key);
      return (
        token === null ? sent : sent.set(STEP_UP_TOKEN_HEADER, token)
      ).send({ newPassword: NEW_PASSWORD });
    };

    const proved = async (tokens: SessionTokens, key: string) =>
      stepUpToken(server, `Bearer ${await personTokenFor(tokens)}`, {
        action: CHANGE,
        body: { newPassword: NEW_PASSWORD },
        idempotencyKey: key,
        password: PASSWORD,
      });

    const signsInWith = async (phone: string, password: string) =>
      (
        await publicly(CORE_AUTH_ROUTES.signInWithPassword, {
          identifier: phone,
          password,
        })
      ).status === 200;

    it('is not changed by a session alone: it asks for the step-up first', async () => {
      const phone = await person();
      const here = await signIn(phone, 'here');

      const answer = await changePassword(here, newKey(), null);

      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({
        code: STEP_UP_REFUSALS.REQUIRED,
        details: { action: CHANGE },
      });
      expect(await signsInWith(phone, PASSWORD)).toBe(true);
      expect(await signsInWith(phone, NEW_PASSWORD)).toBe(false);
    });

    it('changes after a step-up with the current password and a code; every other session ends, this one stays', async () => {
      const phone = await person();
      const here = await signIn(phone, 'here');
      const other = await signIn(phone, 'other');
      const key = newKey();

      const answer = await changePassword(here, key, await proved(here, key));

      expect(answer.status).toBe(204);
      expect(await live(here.accessToken)).toBe(true);
      expect(await live(other.accessToken)).toBe(false);
      expect(await signsInWith(phone, NEW_PASSWORD)).toBe(true);
    });

    it('is set first, on an account with none, after a step-up with a code', async () => {
      const phone = await person(null);
      // One sign-in code a minute per number, so one session here. That the
      // others end is shown above: the same step saves either password.
      const here = await signInWithCode(phone);
      const key = newKey();
      const auth = `Bearer ${await personTokenFor(here)}`;
      server.sms.reset();

      const started = await startStepUp(server, auth, {
        action: CHANGE,
        body: { newPassword: NEW_PASSWORD },
        idempotencyKey: key,
      });
      expect(started.factor).toBe('code');
      expect(server.sms.last()?.to).toBe(phone);
      const token = await stepUpToken(server, auth, {
        action: CHANGE,
        body: { newPassword: NEW_PASSWORD },
        idempotencyKey: key,
      });

      expect((await changePassword(here, key, token)).status).toBe(204);
      expect(await live(here.accessToken)).toBe(true);
      expect(await signsInWith(phone, NEW_PASSWORD)).toBe(true);
    });

    it('has no route of its own for a code any more: the step-up sends one', async () => {
      const here = await signIn(await person(), 'here');
      const answer = await asPerson(here, 'post', '/me/password-code', {});
      expect(answer.status).toBe(404);
    });
  });

  describe('businesses', () => {
    /** A business the person starts: in set-up, theirs. */
    const startBusiness = async (userId: string, name: string) => {
      await giveFakePasskey(server.parts.core.passkeys, userId);
      return server.parts.core.onboarding.startBusiness({
        userId,
        country: 'CM',
        name,
        legalForm: 'sarl',
        registration: { niu: 'M012345678901A', tax_regime: 'real' },
      });
    };

    const listOf = async (tokens: SessionTokens) => {
      const answer = await asPerson(tokens, 'get', CORE_ME_ROUTES.businesses);
      expect(answer.status).toBe(200);
      return myBusinesses.parse(answer.body).businesses;
    };

    it('is empty for a person in no business', async () => {
      const here = await signIn(await person(), 'here');

      expect(await listOf(here)).toEqual([]);
    });

    it('shows the owner their business while it is set up, and a colleague only once it opens (ADR 0082)', async () => {
      const owner = await signIn(await person(), 'owner');
      const colleague = await signIn(await person(), 'colleague');
      const made = await startBusiness(owner.userId, 'Ada Boutique');
      const scope = {
        tenantId: made.business.tenantId,
        businessId: made.business.id,
      };
      const { access, onboarding } = server.parts.core;
      const roles = await access.listRoles({
        scope,
        actorUserId: owner.userId,
      });
      const cashier = roles.find((role) => role.key === 'cashier');
      if (!cashier) throw new Error('the business has no cashier role');
      await access.addMember({
        scope,
        actorUserId: owner.userId,
        userId: colleague.userId,
        roleId: cashier.id,
      });

      expect(await listOf(owner)).toEqual([
        {
          businessId: made.business.id,
          tenantId: made.business.tenantId,
          name: 'Ada Boutique',
          country: 'CM',
          currency: 'XAF',
          status: 'SETUP',
          isOwner: true,
          roleKey: 'owner',
        },
      ]);
      // A member already, but the business is not open to them yet.
      expect(await listOf(colleague)).toEqual([]);

      const actor = { userId: owner.userId, isOwner: true, permissions: [] };
      await onboarding.setUpBooks({
        scope,
        actor,
        chart: { from: 'template' },
      });
      await onboarding.chooseProducts({
        scope,
        actor,
        products: ['sales'],
        cycle: 'monthly',
      });

      expect(await listOf(colleague)).toEqual([
        expect.objectContaining({
          businessId: made.business.id,
          status: 'ACTIVE',
          isOwner: false,
          roleKey: 'cashier',
        }),
      ]);
    });

    it('lists several by name', async () => {
      const here = await signIn(await person(), 'here');
      await startBusiness(here.userId, 'Zed Hardware');
      await startBusiness(here.userId, 'Mid Bakery');

      expect((await listOf(here)).map(({ name }) => name)).toEqual([
        'Mid Bakery',
        'Zed Hardware',
      ]);
    });
  });

  describe('only a person may call these', () => {
    const route = CORE_ME_ROUTES.sessions;

    it('not without a token', async () => {
      expect((await http().get(route)).status).toBe(401);
    });

    it('not the gateway with its own token', async () => {
      const token = await server.gateway.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_FORWARD_SCOPE, ...Object.values(GATEWAY_SCOPES)],
      });

      const answer = await http()
        .get(route)
        .set('Authorization', `Bearer ${token}`);

      expect(answer.status).toBe(403);
    });

    it('not a person in a business: that token is for business routes', async () => {
      const token = await server.gateway.userToken({
        audience: 'core',
        userId: newId(),
        tenantId: newId(),
        businessId: newId(),
        sessionId: newId(),
        permissions: [],
      });

      const answer = await http()
        .get(route)
        .set('Authorization', `Bearer ${token}`);

      expect(answer.status).toBe(403);
    });

    it('not a person token signed with a key core was never given', async () => {
      const token = await server.impostor.personToken({
        audience: 'core',
        userId: newId(),
        sessionId: newId(),
        signedInAt: new Date().toISOString(),
        setupOnly: false,
      });

      const answer = await http()
        .get(route)
        .set('Authorization', `Bearer ${token}`);

      expect(answer.status).toBe(401);
    });
  });

  it('never writes a code, a password or a phone number to the log', async () => {
    server.memory.clear();
    const phone = await person(null);
    const here = await signInWithCode(phone);
    // A first password, after a step-up with a code (ADR 0088).
    const auth = `Bearer ${await personTokenFor(here)}`;
    const passwordChange = {
      action: 'core.password.change',
      body: { newPassword: NEW_PASSWORD },
      idempotencyKey: 'me-log-1',
    };
    await startStepUp(server, auth, passwordChange);
    const code = lastCode();
    const token = await stepUpToken(server, auth, passwordChange);
    const changed = await http()
      .put(CORE_ME_ROUTES.password)
      .set('Authorization', auth)
      .set('Idempotency-Key', 'me-log-1')
      .set(STEP_UP_TOKEN_HEADER, token)
      .send({ newPassword: NEW_PASSWORD });
    expect(changed.status).toBe(204);

    const log = server.memory.text();
    for (const secret of [phone, code, NEW_PASSWORD, here.accessToken, token]) {
      expect(secret.length).toBeGreaterThan(0);
      expect(log).not.toContain(secret);
    }
  });
});
