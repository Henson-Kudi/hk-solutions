import {
  ADMISSION_REFUSALS,
  CORE_GATEWAY_ROUTES,
  GATEWAY_SCOPES,
  admission,
  authenticatedSession,
} from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { giveFakePasskey, tokensOf } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import { createUuidV7Generator } from '@hk/platform/universal';
import request from 'supertest';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The two questions the gateway asks core (@hk/contracts/core-api, ADR
 * 0067), over HTTP, with core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * People sign up and businesses are made through core's use cases, as
 * their own routes will do. Every name, phone number and password here is
 * invented.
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

const PASSWORD = 'Sunrise42-blue'; // gitleaks:allow (made up for the tests)
const newId = createUuidV7Generator();

describeWithPostgres('what the gateway asks core', () => {
  let server: TestServer;
  let people = 0;

  const http = () => request(server.app.getHttpServer());
  const asGateway = (scopes: string[] = Object.values(GATEWAY_SCOPES)) =>
    server.gateway.serviceToken({ audience: 'core', scopes });

  /**
   * Every refusal an admission was given in this file, when asked as the
   * gateway asks and in the form the contract gives: its code, and its status.
   */
  const refusals = new Map<string, number>();

  const ask = async (
    route: string,
    body: object,
    token?: string,
  ): Promise<request.Response> => {
    const answer = await http()
      .post(route)
      .set('Authorization', `Bearer ${token ?? (await asGateway())}`)
      .send(body);
    if (
      route === CORE_GATEWAY_ROUTES.admit &&
      token === undefined &&
      answer.status > 400
    ) {
      refusals.set(String(answer.body.code), answer.status);
    }
    return answer;
  };

  /** A person who signed up, proved their number is theirs, and signed in. */
  const signedIn = async () => {
    people += 1;
    const phone = `+2376000003${String(people).padStart(2, '0')}`;
    const { accounts, sessions } = server.parts.core;
    const signedUp = await accounts.signUp({
      name: 'Ada Example',
      phone,
      password: PASSWORD,
    });
    const code = /\b(\d{6})\b/.exec(server.sms.last()?.text ?? '')?.[1] ?? '';
    await accounts.verifyCode({ identifier: phone, code });
    const tokens = tokensOf(
      await sessions.signInWithPassword({
        identifier: phone,
        password: PASSWORD,
      }),
    );
    // The tokens name the same person.
    expect(tokens.userId).toBe(signedUp.userId);
    return { phone, ...tokens };
  };

  /** A person with a business of theirs, still being set up. */
  const withBusiness = async () => {
    const person = await signedIn();
    await giveFakePasskey(server.parts.core.passkeys, person.userId);
    const made = await server.parts.core.onboarding.startBusiness({
      userId: person.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    return {
      ...person,
      tenantId: made.business.tenantId,
      businessId: made.business.id,
      mainBranchId: made.mainBranch.id,
    };
  };

  /**
   * A second person, made a member of the owner's business with a role that
   * is not the owner's. Written straight into the database, as an accepted
   * invitation will write it: invitations have no route yet.
   */
  const colleagueOf = async (owner: { userId: string; businessId: string }) => {
    const person = await signedIn();
    const { admin, name } = server.schema;
    const role = await admin.query<{ id: string }>(
      `select id from ${name}.roles
        where business_id = $1 and key is distinct from 'owner'
        order by key limit 1`,
      [owner.businessId],
    );
    const roleId = role.rows[0]?.id;
    if (roleId === undefined) throw new Error('the business has no other role');
    // The owner's own rows, with the person and the role changed.
    await admin.query(
      `insert into ${name}.memberships
       select (jsonb_populate_record(null::${name}.memberships,
                 to_jsonb(m) || jsonb_build_object(
                   'id', $1::text, 'user_id', $2::text, 'role_id', $3::text))).*
         from ${name}.memberships m
        where m.business_id = $4 and m.user_id = $5`,
      [newId(), person.userId, roleId, owner.businessId, owner.userId],
    );
    await admin.query(
      `insert into ${name}.user_businesses
       select (jsonb_populate_record(null::${name}.user_businesses,
                 to_jsonb(u) || jsonb_build_object(
                   'user_id', $1::text,
                   -- The owner's mark, which this role does not have.
                   'strong_factor_required', false))).*
         from ${name}.user_businesses u
        where u.business_id = $2 and u.user_id = $3`,
      [person.userId, owner.businessId, owner.userId],
    );
    return person;
  };

  /** Gives the business its books and the products, which opens it. */
  const open = async (
    owner: { userId: string; tenantId: string; businessId: string },
    products: readonly ('sales' | 'inventory')[],
  ): Promise<void> => {
    const { onboarding } = server.parts.core;
    const scope = { tenantId: owner.tenantId, businessId: owner.businessId };
    const actor = { userId: owner.userId, isOwner: true, permissions: [] };
    await onboarding.setUpBooks({ scope, actor, chart: { from: 'template' } });
    await onboarding.chooseProducts({
      scope,
      actor,
      products,
      cycle: 'monthly',
    });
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
  }, 60_000);

  beforeEach(() => {
    server.memory.clear();
  });

  describe('whose session is this?', () => {
    const route = CORE_GATEWAY_ROUTES.authenticateSession;

    it('says whose, for a live access token', async () => {
      const person = await signedIn();

      const answered = await ask(route, { accessToken: person.accessToken });

      expect(answered.status).toBe(200);
      // The answer is what the contract says it is.
      expect(authenticatedSession.parse(answered.body)).toEqual(answered.body);
      expect(answered.body).toMatchObject({
        userId: person.userId,
        sessionId: person.sessionId,
        method: 'password',
        accessExpiresAt: person.accessExpiresAt,
      });
    });

    it('answers 401 for a token that is no session, and never says why', async () => {
      const refused = await ask(route, {
        accessToken: 'hka_this-is-not-a-session-of-anyone',
      });

      expect(refused.status).toBe(401);
      expect(refused.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(refused.body).toMatchObject({
        status: 401,
        code: 'IDENTITY_SESSION_INVALID',
      });
    });

    it('answers 401 at once after the person has signed out', async () => {
      const person = await signedIn();
      expect(
        (await ask(route, { accessToken: person.accessToken })).status,
      ).toBe(200);

      await server.parts.core.sessions.signOut({
        userId: person.userId,
        sessionId: person.sessionId,
      });

      const refused = await ask(route, { accessToken: person.accessToken });
      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: 'IDENTITY_SESSION_INVALID' });
    });

    it('does not take a refresh token for an access token', async () => {
      const person = await signedIn();

      const refused = await ask(route, { accessToken: person.refreshToken });

      expect(refused.status).toBe(401);
    });

    it.each([
      ['nothing', {}],
      ['an empty token', { accessToken: '' }],
      ['a token that is not text', { accessToken: 42 }],
      ['something more than the token', { accessToken: 'hka_x', userId: 'me' }],
    ])('refuses a request with %s: 400', async (_case, body) => {
      const refused = await ask(route, body);

      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ code: 'REQUEST_INVALID' });
    });

    it('never writes the access token to the log', async () => {
      const person = await signedIn();
      server.memory.clear();

      await ask(route, { accessToken: person.accessToken });
      await ask(route, { accessToken: `${person.accessToken}x` });

      expect(server.memory.text()).not.toContain(person.accessToken);
      expect(server.memory.entries.length).toBeGreaterThan(0);
    });
  });

  describe('who may ask', () => {
    const route = CORE_GATEWAY_ROUTES.authenticateSession;
    const body = { accessToken: 'hka_anything' };

    it('nobody without a token', async () => {
      const refused = await http().post(route).send(body);

      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    });

    it('no person, whatever they may do', async () => {
      const token = await server.gateway.userToken({
        audience: 'core',
        userId: newId(),
        tenantId: newId(),
        businessId: newId(),
        sessionId: newId(),
        permissions: ['accounts:view', GATEWAY_SCOPES.authenticateSession],
      });

      expect((await ask(route, body, token)).status).toBe(403);
    });

    it('no other service: the scope is the gateway’s alone', async () => {
      // Sales is a service core trusts, and may not ask for this.
      const token = await server.sales.serviceToken({
        audience: 'core',
        scopes: [GATEWAY_SCOPES.authenticateSession],
      });

      expect((await ask(route, body, token)).status).toBe(401);
    });

    it('not the gateway either without the scope of the question', async () => {
      const onlyAdmit = await asGateway([GATEWAY_SCOPES.admit]);
      const onlySession = await asGateway([GATEWAY_SCOPES.authenticateSession]);

      expect((await ask(route, body, onlyAdmit)).status).toBe(403);
      expect(
        (
          await ask(
            CORE_GATEWAY_ROUTES.admit,
            {
              accessToken: 'hka_anything',
              businessId: newId(),
              product: 'core',
              mode: 'read',
            },
            onlySession,
          )
        ).status,
      ).toBe(403);
    });
  });

  describe('may this request go through?', () => {
    const route = CORE_GATEWAY_ROUTES.admit;

    it('yes, for the owner of a business in set-up, on a route of core', async () => {
      const owner = await withBusiness();

      const answered = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'core',
        mode: 'write',
      });

      expect(answered.status).toBe(200);
      expect(admission.parse(answered.body)).toEqual(answered.body);
      expect(answered.body).toMatchObject({
        userId: owner.userId,
        sessionId: owner.sessionId,
        tenantId: owner.tenantId,
        businessId: owner.businessId,
        branchId: null,
        isOwner: true,
        accessExpiresAt: owner.accessExpiresAt,
      });
      expect(answered.body.permissions).toContain('accounts:view');
      // No product yet, so none of a product's permissions.
      expect(answered.body.permissions).not.toContain('invoices:view');
    });

    it('names the branch the request is for', async () => {
      const owner = await withBusiness();

      const answered = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        branchId: owner.mainBranchId,
        product: 'core',
        mode: 'read',
      });

      expect(answered.status).toBe(200);
      expect(answered.body.branchId).toBe(owner.mainBranchId);
    });

    it('no, 401, when the session is not live: asked before anything else', async () => {
      const owner = await withBusiness();
      await server.parts.core.sessions.signOut({
        userId: owner.userId,
        sessionId: owner.sessionId,
      });

      const refused = await ask(route, {
        accessToken: owner.accessToken,
        // Not even a business that exists.
        businessId: newId(),
        product: 'sales',
        mode: 'write',
      });

      expect(refused.status).toBe(401);
      expect(refused.body).toMatchObject({ code: 'IDENTITY_SESSION_INVALID' });
    });

    it('no, 403, for a person who is not a member of the business', async () => {
      const owner = await withBusiness();
      const stranger = await signedIn();

      const refused = await ask(route, {
        accessToken: stranger.accessToken,
        businessId: owner.businessId,
        product: 'core',
        mode: 'read',
      });

      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'IDENTITY_ACCESS_DENIED' });
    });

    it('no, 403, and in the same words, for a business that does not exist', async () => {
      const person = await signedIn();

      const refused = await ask(route, {
        accessToken: person.accessToken,
        businessId: newId(),
        product: 'core',
        mode: 'read',
      });

      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'IDENTITY_ACCESS_DENIED' });
    });

    it('no, 404, for a branch that is not one of the business’s, even for its owner', async () => {
      // An owner is free to work in every branch, so identity lets any id
      // through. Tenancy knows which branches there are.
      const owner = await withBusiness();

      const refused = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        branchId: newId(),
        product: 'core',
        mode: 'read',
      });

      expect(refused.status).toBe(404);
      expect(refused.body).toMatchObject({ code: 'TENANCY_BRANCH_NOT_FOUND' });
    });

    it('asks about the branch before the product: both wrong is a 404', async () => {
      const owner = await withBusiness();

      const refused = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        branchId: newId(),
        // The business has not chosen any product yet.
        product: 'sales',
        mode: 'write',
      });

      expect(refused.status).toBe(404);
      expect(refused.body).toMatchObject({ code: 'TENANCY_BRANCH_NOT_FOUND' });
    });

    it('no, 404, for a branch of another business', async () => {
      const owner = await withBusiness();
      const other = await withBusiness();

      const refused = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        branchId: other.mainBranchId,
        product: 'core',
        mode: 'read',
      });

      expect(refused.status).toBe(404);
      expect(refused.body).toMatchObject({ code: 'TENANCY_BRANCH_NOT_FOUND' });
    });

    it('no, 404, in the same words, for a branch that has been archived; yes while it is open', async () => {
      const owner = await withBusiness();
      const { locations } = server.parts.core;
      const scope = { tenantId: owner.tenantId, businessId: owner.businessId };
      const actor = { userId: owner.userId, isOwner: true, permissions: [] };
      const second = await locations.createBranch({
        scope,
        actor,
        name: 'Second branch',
        code: 'TWO',
      });
      const inSecond = {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        branchId: second.id,
        product: 'core',
        mode: 'read',
      };

      const whileOpen = await ask(route, inSecond);
      await locations.archiveBranch({ scope, actor, branchId: second.id });
      const onceArchived = await ask(route, inSecond);

      expect(whileOpen.status).toBe(200);
      expect(whileOpen.body.branchId).toBe(second.id);
      expect(onceArchived.status).toBe(404);
      expect(onceArchived.body).toMatchObject({
        code: 'TENANCY_BRANCH_NOT_FOUND',
      });
      // Without a branch the business itself is still open to them.
      expect(
        (await ask(route, { ...inSecond, branchId: undefined })).status,
      ).toBe(200);
    });

    it('no, 402, for a product the business does not have, and says which', async () => {
      const owner = await withBusiness();

      const refused = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'sales',
        mode: 'read',
      });

      expect(refused.status).toBe(402);
      expect(refused.headers['content-type']).toContain(
        'application/problem+json',
      );
      expect(refused.body).toMatchObject({
        status: 402,
        code: 'PRODUCT_NOT_ENABLED',
        details: { product: 'sales' },
      });
    });

    it('yes for that product once the business has it, with the product’s permissions', async () => {
      const owner = await withBusiness();
      await open(owner, ['sales']);

      const answered = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'sales',
        mode: 'write',
      });
      const other = await ask(route, {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'payroll',
        mode: 'read',
      });

      expect(answered.status).toBe(200);
      expect(answered.body.permissions).toContain('invoices:view');
      // A product it did not choose is still refused.
      expect(other.status).toBe(402);
    }, 60_000);

    it('no, 403, for a member who is not the owner while the business is being set up; yes once it is open', async () => {
      const owner = await withBusiness();
      const colleague = await colleagueOf(owner);
      const asColleague = {
        accessToken: colleague.accessToken,
        businessId: owner.businessId,
        product: 'core',
        mode: 'read',
      };

      const refused = await ask(route, asColleague);

      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'TENANCY_BUSINESS_IN_SETUP' });
      // The owner is let in meanwhile.
      expect(
        (await ask(route, { ...asColleague, accessToken: owner.accessToken }))
          .status,
      ).toBe(200);

      await open(owner, ['sales']);

      const admitted = await ask(route, asColleague);
      expect(admitted.status).toBe(200);
      expect(admitted.body).toMatchObject({
        userId: colleague.userId,
        businessId: owner.businessId,
        isOwner: false,
      });
    }, 60_000);

    it('lets a request read a product that has lapsed to read-only, and refuses one that writes: 402', async () => {
      const owner = await withBusiness();
      await open(owner, ['sales']);
      // The trial ended ten days ago: past the days of grace, so the product
      // can be read and exported, and nothing in it changed (ADR 0045).
      await server.schema.admin.query(
        `update ${server.schema.name}.entitlement_claims
            set starts_at = now() - interval '40 days',
                ends_at = now() - interval '10 days'
          where business_id = $1 and product = 'sales'`,
        [owner.businessId],
      );
      const request = {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'sales',
      };

      const read = await ask(route, { ...request, mode: 'read' });
      const write = await ask(route, { ...request, mode: 'write' });

      expect(read.status).toBe(200);
      expect(write.status).toBe(402);
      expect(write.body).toMatchObject({
        status: 402,
        code: 'PRODUCT_READ_ONLY',
        details: { product: 'sales' },
      });
    }, 60_000);

    it.each([
      ['no business', { product: 'core', mode: 'read' }],
      [
        'a business that is not an id',
        { businessId: 'ada-boutique', product: 'core', mode: 'read' },
      ],
      [
        'a product that does not exist',
        { businessId: newId(), product: 'astrology', mode: 'read' },
      ],
      ['no mode', { businessId: newId(), product: 'core' }],
      [
        'a mode that is neither read nor write',
        { businessId: newId(), product: 'core', mode: 'delete' },
      ],
      [
        'a field the contract does not have',
        { businessId: newId(), product: 'core', mode: 'read', isOwner: true },
      ],
    ])('refuses a request with %s: 400', async (_case, body) => {
      const refused = await ask(route, { accessToken: 'hka_x', ...body });

      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ code: 'REQUEST_INVALID' });
    });

    it('changes nothing: asked twice, it answers twice, with no key', async () => {
      const owner = await withBusiness();
      const body = {
        accessToken: owner.accessToken,
        businessId: owner.businessId,
        product: 'core',
        mode: 'read',
      };

      const first = await ask(route, body);
      const second = await ask(route, body);

      expect(first.status).toBe(200);
      expect(second.body).toEqual(first.body);
      const keys = await server.schema.admin.query(
        `select count(*) as n from ${server.schema.name}.idempotency_keys`,
      );
      expect(Number(keys.rows[0].n)).toBe(0);
    });

    it('not for an owner with no passkey and no authenticator, in any business: 403 (ADR 0094)', async () => {
      const owner = await withBusiness();
      // As recovery leaves them: their factors gone (ADR 0090).
      await server.schema.admin.query(
        `delete from ${server.schema.name}.passkeys where user_id = $1`,
        [owner.userId],
      );
      const admit = (businessId: string) =>
        ask(route, {
          accessToken: owner.accessToken,
          businessId,
          product: 'core',
          mode: 'read',
        });

      const refused = await admit(owner.businessId);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        code: 'IDENTITY_STRONG_FACTOR_REQUIRED',
      });
      // Said before anything about the business: one that is not theirs
      // gets the same answer.
      expect((await admit(newId())).body.code).toBe(
        'IDENTITY_STRONG_FACTOR_REQUIRED',
      );

      await giveFakePasskey(server.parts.core.passkeys, owner.userId);
      expect((await admit(owner.businessId)).status).toBe(200);
    });

    it('refuses in the ways the contract lists, each with its status, and in no other', () => {
      // Every refusal the tests above were given. The gateway passes on to
      // the client exactly the listed ones, and answers 503 to any other
      // (ADR 0070): a refusal core adds must be added to the contract.
      expect(Object.fromEntries(refusals)).toEqual(ADMISSION_REFUSALS);
    });
  });
});
