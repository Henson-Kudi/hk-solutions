import {
  createFakePasskeyVerifier,
  giveFakePasskey,
  testSecretBox,
  testStepUpSigning,
} from '@hk/core/identity/application';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  CORE_ACCOUNT_ROUTES,
  CORE_AUTH_ROUTES,
  PASSKEYS_OFF,
  CORE_INVITE_ROUTES,
  CORE_MEMBER_ROUTES,
  CORE_LEDGER_ROUTES,
  CORE_ME_ROUTES,
  CORE_REPORT_ROUTES,
  CORE_CONTACT_ROUTES,
  CORE_CATALOG_ROUTES,
  CORE_DOCUMENTS_ROUTES,
  CORE_FILES_ROUTES,
  CORE_BILLING_ROUTES,
  CORE_BRANCH_ROUTES,
  CORE_BUSINESS_ROUTES,
  CORE_COUNTRY_ROUTES,
  CORE_ONBOARDING_ROUTES,
  CORE_ROLE_ROUTES,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  businessMembers,
  branchList,
  accountList,
  businessRoles,
  chargeView,
  entitlementList,
  fileView,
  quoteView,
  businessStarted,
  businessView,
  countries,
  codeVerified,
  invitePreview,
  myBusinesses,
  mySessions,
  preparedAuthenticator,
  productsChosen,
  roleView,
  signInResult,
  signedUp,
  stepUpGranted,
  stepUpStarted,
} from '@hk/contracts/core-api';
import { assembleCore, type Core } from '@hk/core/assembly';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import {
  createFakeEmailSender,
  createFakeSmsSender,
} from '@hk/core/comms/application';
import { CORE_SCHEMA, coreTables } from '@hk/core/schema';
import { cmPack } from '@hk/country-packs/cm';
import { createPackRegistry } from '@hk/country-packs/kernel';
import { createDatabase, type Database } from '@hk/platform/db';
import { createUuidV7Generator, systemClock } from '@hk/platform/universal';
import { pgSchema } from 'drizzle-orm/pg-core';
import { Secret, TOTP } from 'otpauth';
import { PORTS, startStack, type Stack } from './stack';

/**
 * Plan row 3.11 is done when the Compose stack is up, every service says it
 * is ready, and the gateway refuses a route the business has not paid for
 * with 402. This test builds that stack from the apps' images and checks
 * all three, over HTTP, as a client would.
 *
 * The stack sends email, to its Mailpit (ADR 0083), so one person signs up
 * by email through the gateway with the code Mailpit caught. It sends no
 * SMS yet, and opening a business has no route yet, so the person with a
 * phone and their business are made by core's own code, run here against
 * the stack's database as core's own role, the way the onboarding journey
 * does. Signing in goes through the gateway, as a client's would. Every
 * name, number, address and password is invented.
 */

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const WRONG_PASSWORD = 'Lantern58-amber'; // gitleaks:allow (made up for the tests)
const PHONE = '+237600000199';
const TEAM_LEAD_PHONE = '+237600000198';
const HELPER_PHONE = '+237600000197';

const local = (port: number, path: string): string =>
  `http://127.0.0.1:${port}${path}`;

/**
 * The tokens of a one-step sign-in. No one here has an authenticator app, so
 * a sign-in that asks for a second step is a failure (ADR 0088), and one
 * that must set up a strong factor first is the test's to ask for
 * (ADR 0094).
 */
const oneStepTokens = (body: unknown) => {
  const result = signInResult.parse(body);
  if (result.outcome !== 'signed_in') {
    throw new Error('expected a one-step sign-in');
  }
  return result;
};

describe('the Compose stack (plan row 3.11)', () => {
  let stack: Stack | undefined;
  let database: Database | undefined;
  let core: Core;
  let accessToken: string;
  let businessId: string;
  let tenantId: string;
  let ownerId: string;
  let sms: ReturnType<typeof createFakeSmsSender>;

  beforeAll(async () => {
    stack = startStack();
    database = createDatabase({ url: stack.coreDatabaseUrl, name: 'e2e' });
    sms = createFakeSmsSender();
    core = assembleCore({
      database,
      tables: coreTables(pgSchema(CORE_SCHEMA)),
      packs: createPackRegistry([cmPack]),
      clock: systemClock,
      newId: createUuidV7Generator(),
      identity: {
        // Only for the codes made here: the stack's core has its own.
        otpSecret: randomBytes(32),
        passwordHashing: { memoryKiB: 64, passes: 2, parallelism: 1 },
        appName: 'HK',
        inviteLink: (token) => `https://app.example.com/invite#${token}`,
        staffInviteLink: (token) => `https://admin.example.com/join#${token}`,
        recoveryLink: (token) => `https://app.example.com/recovery#${token}`,
        identifierChangeLink: (token) =>
          `https://app.example.com/identifier-change#${token}`,
        // Not what these tests are about.
        warn: () => undefined,
        // Stands in for WebAuthn: an owner needs a passkey (ADR 0094).
        passkeyVerifier: createFakePasskeyVerifier(),
        // Not what these tests are about (ADR 0086).
        stepUp: testStepUpSigning,
        authenticatorSecrets: testSecretBox,
      },
      senders: { sms, email: createFakeEmailSender() },
      billingSettings: {
        priceMoveNoticeDays: 30,
        renewalLeadDays: 7,
        chargeValidDays: 7,
        expiryMarginHours: 48,
      },
    });

    // HK's prices for Cameroon, as HK's staff publish them.
    await core.billing.publishPriceBook({
      staff: {
        staffId: randomUUID(),
        permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
      },
      book: CM_BOOK,
    });

    // A person signs up, proves the number is theirs, and signs in.
    const signedUp = await core.accounts.signUp({
      name: 'Ada Example',
      phone: PHONE,
      password: PASSWORD,
    });
    const code = /\b(\d{6})\b/.exec(sms.last()?.text ?? '')?.[1] ?? '';
    await core.accounts.verifyCode({ identifier: PHONE, code });
    const signedIn = await core.sessions.signInWithPassword({
      identifier: PHONE,
      password: PASSWORD,
    });
    if (signedIn.outcome !== 'signed_in') {
      throw new Error('expected a one-step sign-in (ADR 0088)');
    }
    accessToken = signedIn.accessToken;
    ownerId = signedUp.userId;

    // They set up a passkey, as an owner must (ADR 0094).
    await giveFakePasskey(core.passkeys, signedUp.userId);

    // They open a business, and take a trial of Sales: not of Purchases.
    const made = await core.onboarding.startBusiness({
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
      userId: signedUp.userId,
      country: cmPack.code,
    });
    businessId = made.business.id;
    tenantId = made.business.tenantId;
    const scope = { tenantId: made.business.tenantId, businessId };
    const who = await core.access.authorize({
      userId: signedUp.userId,
      businessId,
    });
    const actor = {
      userId: signedUp.userId,
      isOwner: who.isOwner,
      permissions: who.permissions,
    };
    await core.onboarding.setUpBooks({
      scope,
      actor,
      chart: { from: 'template' },
    });
    await core.onboarding.chooseProducts({
      scope,
      actor,
      products: ['sales'],
      cycle: 'monthly',
    });
  }, 15 * 60_000);

  afterAll(async () => {
    try {
      await database?.close();
    } finally {
      stack?.stop();
    }
  }, 5 * 60_000);

  it.each([
    ['core', PORTS.core],
    ['core-worker', PORTS.worker],
    ['gateway', PORTS.gateway],
    ['admin-gateway', PORTS.adminGateway],
  ])('has %s ready', async (_name, port) => {
    const ready = await fetch(local(port, '/health/ready'));
    expect(ready.status).toBe(200);
  });

  const through = (path: string, headers: Record<string, string>) =>
    fetch(local(PORTS.gateway, path), { headers });

  it('refuses a route of a product the business has not taken, with 402', async () => {
    const refused = await through('/v1/purchases/orders', {
      authorization: `Bearer ${accessToken}`,
      'x-business-id': businessId,
    });
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({
      code: 'PRODUCT_NOT_ENABLED',
    });
  });

  it('lets a route of a product the business has taken through, to a service that is not built yet: 503', async () => {
    const passed = await through('/v1/sales/invoices', {
      authorization: `Bearer ${accessToken}`,
      'x-business-id': businessId,
    });
    expect(passed.status).toBe(503);
    // Not that core could not be asked: core said yes, and there is no
    // Sales service to send it to.
    expect(await passed.json()).toMatchObject({
      code: 'GATEWAY_SERVICE_NOT_DEPLOYED',
    });
  });

  const postThrough = (path: string, body: object) =>
    fetch(local(PORTS.gateway, `/v1${path}`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('signs a person in through the gateway, with no session yet, and the session works (ADR 0080)', async () => {
    const signedIn = await postThrough(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: PHONE,
      password: PASSWORD,
      deviceName: 'e2e',
    });
    expect(signedIn.status).toBe(200);
    const tokens = oneStepTokens(await signedIn.json());

    const passed = await through('/v1/sales/invoices', {
      authorization: `Bearer ${tokens.accessToken}`,
      'x-business-id': businessId,
    });
    expect(passed.status).toBe(503);

    // A route of the person's own account: a session, no business.
    const mine = await through(`/v1${CORE_ME_ROUTES.sessions}`, {
      authorization: `Bearer ${tokens.accessToken}`,
    });
    expect(mine.status).toBe(200);
    const { sessions } = mySessions.parse(await mine.json());
    expect(sessions.find((session) => session.current)?.id).toBe(
      tokens.sessionId,
    );

    // The person's businesses: the one opened above, theirs.
    const theirs = await through(`/v1${CORE_ME_ROUTES.businesses}`, {
      authorization: `Bearer ${tokens.accessToken}`,
    });
    expect(theirs.status).toBe(200);
    expect(myBusinesses.parse(await theirs.json()).businesses).toEqual([
      expect.objectContaining({
        businessId,
        name: 'Ada Boutique',
        status: 'ACTIVE',
        isOwner: true,
      }),
    ]);
  });

  /** The text of the newest email Mailpit caught for an address, with this subject. */
  const lastEmailTo = async (
    address: string,
    subject: string,
  ): Promise<string> => {
    const query = encodeURIComponent(`to:"${address}"`);
    // Sent before core answers, but give Mailpit a moment to file it.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const search = await fetch(
        local(PORTS.mailpit, `/api/v1/search?query=${query}`),
      );
      const { messages } = (await search.json()) as {
        messages: { ID: string; Subject: string }[];
      };
      // Newest first.
      const found = messages.find((message) => message.Subject === subject);
      if (found) {
        const message = await fetch(
          local(PORTS.mailpit, `/api/v1/message/${found.ID}`),
        );
        return ((await message.json()) as { Text: string }).Text;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('Mailpit caught no such email for the address');
  };

  /** Signs a person up by email through the gateway, and verifies it. */
  const signUpByEmail = async (email: string, name: string) => {
    const signUp = await postThrough(CORE_AUTH_ROUTES.signUp, {
      name,
      email,
      password: PASSWORD,
      locale: 'en',
    });
    expect(signUp.status).toBe(201);
    expect(signedUp.parse(await signUp.json()).codeSent).toMatchObject({
      kind: 'email',
      channel: 'email',
    });
    const text = await lastEmailTo(email, 'HK: your verification code');
    const code = /\b(\d{6})\b/.exec(text)?.[1];
    expect(code).toBeDefined();
    const verified = await postThrough(CORE_AUTH_ROUTES.verifyCode, {
      identifier: email,
      code,
    });
    expect(verified.status).toBe(200);
    // The last code verified signs the person in (ADR 0133).
    const answer = codeVerified.parse(await verified.json());
    expect(answer).toMatchObject({ outcome: 'signed_in', complete: true });
  };

  const signInThrough = async (identifier: string) => {
    const signedIn = await postThrough(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier,
      password: PASSWORD,
    });
    expect(signedIn.status).toBe(200);
    return oneStepTokens(await signedIn.json());
  };

  it('signs a person up by email through the gateway, with the code core emailed (ADR 0083)', async () => {
    const email = `e2e-${randomUUID()}@example.com`;

    await signUpByEmail(email, 'Bea Mbarga');

    await signInThrough(email);
  });

  it('takes an invited person from the emailed link into the business, through the gateway (ADR 0084)', async () => {
    const email = `e2e-${randomUUID()}@example.com`;
    const owner = await signInThrough(PHONE);
    const roles = await core.access.listRoles({
      scope: { tenantId, businessId },
      actorUserId: owner.userId,
    });
    const cashier = roles.find((role) => role.key === 'cashier');
    if (!cashier) throw new Error('the business has no cashier role');

    // The owner invites, in the business.
    const invited = await fetch(
      local(PORTS.gateway, `/v1${CORE_INVITE_ROUTES.invites}`),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${owner.accessToken}`,
          'x-business-id': businessId,
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({ identifier: email, roleId: cashier.id }),
      },
    );
    expect(invited.status).toBe(201);

    // The link, in the email Mailpit caught: the token after "#".
    const text = await lastEmailTo(
      email,
      'Ada Boutique invites you to join their team on HK',
    );
    // The stack's INVITE_LINK_BASE, in docker-compose.yml.
    const token = /http:\/\/hk\.localhost\/invite#(\S+)/.exec(text)?.[1];
    expect(token).toBeDefined();

    // Opened before signing in.
    const preview = await postThrough(CORE_AUTH_ROUTES.previewInvite, {
      token,
    });
    expect(preview.status).toBe(200);
    expect(invitePreview.parse(await preview.json())).toMatchObject({
      businessName: 'Ada Boutique',
      role: { id: cashier.id },
      kind: 'email',
    });

    // The person signs up with that address, signs in, and accepts.
    await signUpByEmail(email, 'Chi Ndi');
    const invitee = await signInThrough(email);
    const accepted = await fetch(
      local(PORTS.gateway, `/v1${CORE_ME_ROUTES.acceptInvite}`),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${invitee.accessToken}`,
        },
        body: JSON.stringify({ token }),
      },
    );
    expect(accepted.status).toBe(200);

    // The business is now theirs to enter.
    const theirs = await through(`/v1${CORE_ME_ROUTES.businesses}`, {
      authorization: `Bearer ${invitee.accessToken}`,
    });
    expect(myBusinesses.parse(await theirs.json()).businesses).toEqual([
      expect.objectContaining({
        businessId,
        name: 'Ada Boutique',
        isOwner: false,
        roleKey: 'cashier',
      }),
    ]);
  });

  it('holds a member whose role requires it to setting up the authenticator, through the gateway, and then lets them in (ADR 0094)', async () => {
    const email = `e2e-${randomUUID()}@example.com`;
    const owner = await signInThrough(PHONE);
    await signUpByEmail(email, 'Dia Example');
    const { userId } = await signInThrough(email);
    const scope = { tenantId, businessId };
    const role = await core.access.createRole({
      scope,
      actorUserId: owner.userId,
      name: 'Back office',
      permissions: ['invoices:view'],
      requiresStrongFactor: true,
    });
    await core.access.addMember({
      scope,
      actorUserId: owner.userId,
      userId,
      roleId: role.id,
    });

    const answer = await postThrough(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: email,
      password: PASSWORD,
    });
    const held = signInResult.parse(await answer.json());
    if (held.outcome !== 'setup_required') {
      throw new Error('expected a setup-only session');
    }
    const authorization = `Bearer ${held.accessToken}`;
    const send = (method: string, path: string, body?: object) =>
      fetch(local(PORTS.gateway, `/v1${path}`), {
        method,
        headers: {
          authorization,
          'x-business-id': businessId,
          'idempotency-key': randomUUID(),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

    // Neither their account nor the business, until one is set up.
    for (const path of [CORE_ME_ROUTES.sessions, '/sales/invoices']) {
      const refused = await send('GET', path);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        code: 'IDENTITY_STRONG_FACTOR_REQUIRED',
      });
    }

    // The app, with no step-up: they have only just signed in.
    const setup = await send('POST', CORE_ME_ROUTES.authenticatorSetup);
    const { secret } = preparedAuthenticator.parse(await setup.json());
    const checked = await send('POST', CORE_ME_ROUTES.authenticatorCheck, {
      code: TOTP.generate({ secret: Secret.fromBase32(secret) }),
    });
    expect(checked.status).toBe(204);
    const on = await send('POST', CORE_ME_ROUTES.authenticator);
    expect(on.status).toBe(200);

    // The same session is now a whole one.
    expect((await send('GET', CORE_ME_ROUTES.sessions)).status).toBe(200);
    expect((await send('GET', '/sales/invoices')).status).toBe(503);
  });

  it('lets a member change a role only once they have confirmed it, through the gateway (ADR 0096)', async () => {
    // Someone who leads the team. Made by core's own code, as the owner is:
    // the gateway allows one address twenty requests to /auth a minute, and
    // the tests of signing in need those. The authenticator app is set up
    // through the gateway, since the stack's own key seals its secret.
    const { userId } = await core.accounts.signUp({
      name: 'Sam Example',
      phone: TEAM_LEAD_PHONE,
      password: PASSWORD,
    });
    await core.accounts.verifyCode({
      identifier: TEAM_LEAD_PHONE,
      code: /\b(\d{6})\b/.exec(sms.last()?.text ?? '')?.[1] ?? '',
    });
    const scope = { tenantId, businessId };
    const team = await core.access.createRole({
      scope,
      actorUserId: ownerId,
      name: 'Team lead',
      permissions: ['roles:view', 'roles:manage', 'invoices:view'],
      requiresStrongFactor: true,
    });
    await core.access.addMember({
      scope,
      actorUserId: ownerId,
      userId,
      roleId: team.id,
    });
    const held = await core.sessions.signInWithPassword({
      identifier: TEAM_LEAD_PHONE,
      password: PASSWORD,
    });
    if (held.outcome !== 'setup_required') {
      throw new Error('expected a setup-only session');
    }
    const send = (
      method: string,
      path: string,
      body?: object,
      headers: Record<string, string> = {},
    ) =>
      fetch(local(PORTS.gateway, `/v1${path}`), {
        method,
        headers: {
          authorization: `Bearer ${held.accessToken}`,
          'x-business-id': businessId,
          'idempotency-key': randomUUID(),
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const setup = await send('POST', CORE_ME_ROUTES.authenticatorSetup);
    const { secret } = preparedAuthenticator.parse(await setup.json());
    const app = { secret: Secret.fromBase32(secret) };
    const checked = await send('POST', CORE_ME_ROUTES.authenticatorCheck, {
      code: TOTP.generate(app),
    });
    expect(checked.status).toBe(204);
    expect((await send('POST', CORE_ME_ROUTES.authenticator)).status).toBe(200);

    // A new role: no confirmation, since nobody has it yet.
    const made = await send('POST', CORE_ROLE_ROUTES.roles, {
      name: 'Helper',
      permissions: ['invoices:view'],
    });
    expect(made.status).toBe(201);
    const helper = roleView.parse(await made.json());

    // Changing it: refused, then confirmed with a code from the app.
    const path = CORE_ROLE_ROUTES.role.replace(':roleId', helper.id);
    const body = { name: 'Assistant', permissions: ['roles:view'] };
    const key = randomUUID();
    const refused = await send('PATCH', path, body, { 'idempotency-key': key });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
    });
    const begun = await send('POST', CORE_ME_ROUTES.stepUp, {
      action: 'core.roles.update',
      businessId,
      idempotencyKey: key,
      request: { params: { roleId: helper.id }, body },
    });
    expect(begun.status).toBe(201);
    const started = stepUpStarted.parse(await begun.json());
    expect(started.factor).toBe('authenticator');
    expect(started.summary).toBe(
      'Change the role “Helper” in Ada Boutique: rename it “Assistant”; allow roles:view; no longer allow invoices:view',
    );
    const proved = await send(
      'POST',
      CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', started.stepUpId),
      {
        factor: 'authenticator',
        // A code is taken once, and setting up used this half minute's: the
        // next one is accepted already.
        code: TOTP.generate({ ...app, timestamp: Date.now() + 30_000 }),
      },
    );
    expect(proved.status).toBe(200);
    const { token } = stepUpGranted.parse(await proved.json());
    const changed = await send('PATCH', path, body, {
      'idempotency-key': key,
      [STEP_UP_TOKEN_HEADER]: token,
    });
    expect(changed.status).toBe(200);
    const listed = await send('GET', CORE_ROLE_ROUTES.roles);
    expect(businessRoles.parse(await listed.json()).roles).toContainEqual({
      id: helper.id,
      key: null,
      name: 'Assistant',
      permissions: ['roles:view'],
      requiresStrongFactor: false,
    });
  });

  it('signs a suspended member out at once, through the gateway, and asks to confirm a removal (ADR 0097)', async () => {
    // Made by core's own code, to keep off the limit on /auth.
    const { userId } = await core.accounts.signUp({
      name: 'Hal Example',
      phone: HELPER_PHONE,
      password: PASSWORD,
    });
    await core.accounts.verifyCode({
      identifier: HELPER_PHONE,
      code: /\b(\d{6})\b/.exec(sms.last()?.text ?? '')?.[1] ?? '',
    });
    const acting = {
      scope: { tenantId, businessId },
      actorUserId: ownerId,
    };
    const cashier = (await core.access.listRoles(acting)).find(
      ({ key }) => key === 'cashier',
    );
    const { id } = await core.access.addMember({
      ...acting,
      userId,
      roleId: cashier?.id ?? '',
    });
    const signedIn = await core.sessions.signInWithPassword({
      identifier: HELPER_PHONE,
      password: PASSWORD,
    });
    if (signedIn.outcome !== 'signed_in') {
      throw new Error('expected a one-step sign-in');
    }
    const theirs = async () =>
      (
        await through(`/v1${CORE_ME_ROUTES.sessions}`, {
          authorization: `Bearer ${signedIn.accessToken}`,
        })
      ).status;
    expect(await theirs()).toBe(200);

    const asOwner = (method: string, path: string) =>
      fetch(local(PORTS.gateway, `/v1${path}`), {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          'x-business-id': businessId,
          'idempotency-key': randomUUID(),
        },
      });
    const suspended = await asOwner(
      'POST',
      CORE_MEMBER_ROUTES.suspend.replace(':memberId', id),
    );
    expect(suspended.status).toBe(200);
    expect(await theirs()).toBe(401);

    const removed = await asOwner(
      'DELETE',
      CORE_MEMBER_ROUTES.member.replace(':memberId', id),
    );
    expect(removed.status).toBe(403);
    expect(await removed.json()).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
    });
    const listed = await asOwner('GET', CORE_MEMBER_ROUTES.members);
    expect(businessMembers.parse(await listed.json()).members).toContainEqual(
      expect.objectContaining({ id, name: 'Hal Example', status: 'suspended' }),
    );
  });

  it('takes a person from creating a business to using its product, through the gateway alone (ADR 0098)', async () => {
    const send = (method: string, path: string, body?: object, id?: string) =>
      fetch(local(PORTS.gateway, `/v1${path}`), {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          'idempotency-key': randomUUID(),
          ...(id ? { 'x-business-id': id } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const made = await send('POST', CORE_ME_ROUTES.businesses, {
      country: cmPack.code,
      name: 'Ada Grocery',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901B', tax_regime: 'real' },
    });
    expect(made.status).toBe(201);
    const { businessId: id } = businessStarted.parse(await made.json());

    // What the country asks for, and the business it made (ADR 0099).
    const asked = await send('GET', CORE_COUNTRY_ROUTES.countries);
    expect(asked.status).toBe(200);
    expect(
      countries.parse(await asked.json()).countries.map(({ code }) => code),
    ).toContain(cmPack.code);
    const seen = await send(
      'GET',
      CORE_BUSINESS_ROUTES.business,
      undefined,
      id,
    );
    expect(seen.status).toBe(200);
    expect(businessView.parse(await seen.json())).toMatchObject({
      id,
      name: 'Ada Grocery',
      hiddenFields: [],
    });

    // A second branch, then both, through the gateway (ADR 0100).
    const branch = await send(
      'POST',
      CORE_BRANCH_ROUTES.branches,
      { name: 'Bonamoussadi', code: 'bona' },
      id,
    );
    expect(branch.status).toBe(201);
    const branches = await send(
      'GET',
      `${CORE_BRANCH_ROUTES.branches}?includeArchived=true`,
      undefined,
      id,
    );
    expect(branches.status).toBe(200);
    expect(
      branchList.parse(await branches.json()).branches.map(({ code }) => code),
    ).toEqual(expect.arrayContaining(['MAIN', 'BONA']));

    // Not bought yet.
    expect((await send('GET', '/sales/invoices', undefined, id)).status).toBe(
      402,
    );
    const books = await send(
      'POST',
      CORE_ONBOARDING_ROUTES.books,
      { chart: { from: 'template' } },
      id,
    );
    expect(books.status).toBe(200);
    const products = await send(
      'POST',
      CORE_ONBOARDING_ROUTES.products,
      { products: ['sales'], cycle: 'monthly' },
      id,
    );
    expect(products.status).toBe(200);
    expect(productsChosen.parse(await products.json())).toMatchObject({
      started: true,
      progress: { next: null, complete: true },
    });
    // Its chart, through the gateway, and an account of its own (ADR 0104).
    const chart = await send(
      'GET',
      CORE_ACCOUNT_ROUTES.accounts,
      undefined,
      id,
    );
    const banks = accountList
      .parse(await chart.json())
      .accounts.find(({ code }) => code === '52');
    const bank = await send(
      'POST',
      CORE_ACCOUNT_ROUTES.accounts,
      {
        code: '522',
        name: { en: 'Second bank', fr: 'Deuxième banque' },
        parentId: banks?.id,
      },
      id,
    );
    expect(bank.status).toBe(201);
    // Its books: what it has not recorded yet, and what it has not bought
    // (ADR 0105).
    const opening = await send(
      'GET',
      CORE_LEDGER_ROUTES.openingBalances,
      undefined,
      id,
    );
    expect(await opening.json()).toEqual({ opening: null });
    const today = new Date().toISOString().slice(0, 10);
    const lines = await send(
      'GET',
      `${CORE_REPORT_ROUTES.generalLedger}?from=${today}&to=${today}`,
      undefined,
      id,
    );
    expect(await lines.json()).toMatchObject({ from: today, accounts: [] });
    // A customer, numbered under the collective account (ADR 0107).
    const contactId = randomUUID();
    const customer = await send(
      'POST',
      CORE_CONTACT_ROUTES.contacts,
      {
        contactId,
        fields: { kind: 'person', name: 'Bea Example', roles: ['customer'] },
      },
      id,
    );
    expect(customer.status).toBe(201);
    expect(await customer.json()).toMatchObject({
      id: contactId,
      accounts: [
        { role: 'customer', number: expect.stringMatching(/-00001$/) },
      ],
    });
    // The catalog's groundwork: a category and a unit, then the list (ADR 0109).
    const categoryId = randomUUID();
    expect(
      (
        await send(
          'POST',
          CORE_CATALOG_ROUTES.categories,
          { categoryId, fields: { name: 'Phones' } },
          id,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await send(
          'POST',
          CORE_CATALOG_ROUTES.units,
          { unitId: randomUUID(), fields: { name: 'Bale', kind: 'QUANTITY' } },
          id,
        )
      ).status,
    ).toBe(201);
    const categories = await send(
      'GET',
      CORE_CATALOG_ROUTES.categories,
      undefined,
      id,
    );
    expect(await categories.json()).toMatchObject({
      categories: [{ id: categoryId, name: 'Phones', parentId: null }],
    });
    // An item, then what its code names, as a till would scan it (ADR 0110).
    const itemId = randomUUID();
    const item = await send(
      'POST',
      CORE_CATALOG_ROUTES.items,
      {
        itemId,
        fields: {
          name: 'Kora K3 phone',
          price: '85000',
          sku: 'TEL-E2E',
          categoryId,
        },
      },
      id,
    );
    expect(item.status).toBe(201);
    const found = await send(
      'GET',
      `${CORE_CATALOG_ROUTES.itemLookup}?code=tel-e2e`,
      undefined,
      id,
    );
    expect(await found.json()).toMatchObject({
      item: { id: itemId, sku: 'TEL-E2E', price: '85000' },
      packaging: null,
      variant: null,
    });
    // A logo, its bytes streamed through the gateway to the stack's object
    // store (ADR 0112): a 1×1 PNG.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const uploaded = await fetch(
      local(
        PORTS.gateway,
        `/v1${CORE_FILES_ROUTES.files}?purpose=image&name=logo.png`,
      ),
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'x-business-id': id,
          'content-type': 'image/png',
        },
        body: png,
      },
    );
    expect(uploaded.status).toBe(201);
    const logo = fileView.parse(await uploaded.json());
    expect(logo).toMatchObject({ name: 'logo.png', size: png.length });
    // Its documents' style, then a sample in it: a page, and a PDF from the
    // stack's Gotenberg (ADR 0111).
    expect(
      (
        await send(
          'PUT',
          CORE_DOCUMENTS_ROUTES.style,
          {
            version: 0,
            style: {
              accentColour: '#0F766E',
              logoFileId: logo.id,
              // The same image as the company stamp (ADR 0117).
              stampFileId: logo.id,
              footer: null,
              paymentInstructions: null,
              receiptPaper: '80mm',
            },
          },
          id,
        )
      ).status,
    ).toBe(200);
    const page = await send(
      'GET',
      `${CORE_DOCUMENTS_ROUTES.stylePreview}?type=invoice&locale=fr`,
      undefined,
      id,
    );
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('SPÉCIMEN');
    expect(html).toContain(`data:image/png;base64,${png.toString('base64')}`);
    expect(html).toContain('<div class="company-stamp">');
    const logoRead = await send(
      'GET',
      CORE_DOCUMENTS_ROUTES.styleLogo,
      undefined,
      id,
    );
    expect(logoRead.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await logoRead.arrayBuffer()).equals(png)).toBe(true);
    const stampRead = await send(
      'GET',
      CORE_DOCUMENTS_ROUTES.styleStamp,
      undefined,
      id,
    );
    expect(stampRead.status).toBe(200);
    expect(Buffer.from(await stampRead.arrayBuffer()).equals(png)).toBe(true);
    const pdf = await send(
      'GET',
      `${CORE_DOCUMENTS_ROUTES.stylePreview}?type=receipt&format=pdf`,
      undefined,
      id,
    );
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    expect(
      (await send('GET', CORE_LEDGER_ROUTES.periods, undefined, id)).status,
    ).toBe(403);
    // What it now has, and what it would pay (ADR 0101).
    const has = await send(
      'GET',
      CORE_BILLING_ROUTES.entitlements,
      undefined,
      id,
    );
    expect(entitlementList.parse(await has.json()).entitlements).toContainEqual(
      expect.objectContaining({ product: 'sales', standing: 'TRIAL' }),
    );
    const price = await send(
      'GET',
      `${CORE_BILLING_ROUTES.quote}?products=sales&cycle=yearly`,
      undefined,
      id,
    );
    expect(quoteView.parse(await price.json())).toMatchObject({
      cycle: 'yearly',
      periodMonths: 12,
    });

    // What it is to pay, and cancelling, which a session alone cannot do
    // (ADR 0103).
    const charge = await send(
      'POST',
      CORE_BILLING_ROUTES.charges,
      undefined,
      id,
    );
    expect(charge.status).toBe(200);
    expect(chargeView.parse(await charge.json())).toMatchObject({
      status: 'OPEN',
      products: ['sales'],
    });
    const cancelled = await send(
      'POST',
      CORE_BILLING_ROUTES.cancel,
      undefined,
      id,
    );
    expect(cancelled.status).toBe(403);
    expect(await cancelled.json()).toMatchObject({
      code: STEP_UP_REFUSALS.REQUIRED,
    });

    // On trial: let through, to a service that is not built yet.
    expect((await send('GET', '/sales/invoices', undefined, id)).status).toBe(
      503,
    );
  });

  it('answers a wrong password through the gateway with 401, as core gave it', async () => {
    const refused = await postThrough(CORE_AUTH_ROUTES.signInWithPassword, {
      identifier: PHONE,
      password: WRONG_PASSWORD,
    });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({
      code: 'IDENTITY_CREDENTIALS_INVALID',
    });
  });

  it('tells a client through the gateway that passkeys are off until a domain is set (ADR 0085)', async () => {
    const refused = await postThrough(
      CORE_AUTH_ROUTES.passkeySignInOptions,
      {},
    );
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ code: PASSKEYS_OFF });
  });

  it('asks who is calling first: 401 without a token', async () => {
    const unknown = await through('/v1/purchases/orders', {
      'x-business-id': businessId,
    });
    expect(unknown.status).toBe(401);
  });

  it('lets HK’s first administrator through the admin gateway to core, and nobody else (ADR 0121, ADR 0122)', async () => {
    // The first administrator joins and signs in, as start-platform.js and
    // the staff console will have them do. Made up for the tests.
    const email = 'first-admin@example.test';
    const password = 'Quarry41-violet'; // gitleaks:allow (made up for the tests)
    const { token } = await core.staff.startPlatform({
      email,
      name: 'Ada Example',
    });
    const toAdmin = (
      path: string,
      sent: { token?: string; body?: object } = {},
    ) =>
      fetch(local(PORTS.adminGateway, path), {
        method: sent.body === undefined ? 'GET' : 'POST',
        headers: {
          ...(sent.token === undefined
            ? {}
            : { authorization: `Bearer ${sent.token}` }),
          ...(sent.body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
        },
        ...(sent.body === undefined ? {} : { body: JSON.stringify(sent.body) }),
      });

    // Joining and signing in, through the admin gateway to core's
    // staff-public routes (ADR 0122).
    const opened = await toAdmin('/v1/staff/join/open', { body: { token } });
    expect(opened.status).toBe(200);
    const { secret } = (await opened.json()) as { secret: string };
    const joined = await toAdmin('/v1/staff/join/accept', {
      body: {
        token,
        password,
        code: new TOTP({ secret: Secret.fromBase32(secret) }).generate(),
      },
    });
    expect(joined.status).toBe(201);
    const { backupCodes } = (await joined.json()) as { backupCodes: string[] };
    const started = await toAdmin('/v1/staff/auth/sign-in', {
      body: { email, password },
    });
    expect(started.status).toBe(200);
    const { signInToken } = (await started.json()) as { signInToken: string };
    const finished = await toAdmin('/v1/staff/auth/sign-in/second-step', {
      body: { signInToken, code: backupCodes[0] },
    });
    expect(finished.status).toBe(200);
    const staffSession = (await finished.json()) as { accessToken: string };

    // A staff route: the admin gateway checked the session with the
    // stack's core, and core took the staff token it was then sent.
    const roles = await toAdmin('/v1/staff/roles', {
      token: staffSession.accessToken,
    });
    expect(roles.status).toBe(200);
    const admin = (
      (await roles.json()) as { roles: { id: string; key: string | null }[] }
    ).roles.find((role) => role.key === 'hk_admin');
    expect(admin).toBeDefined();

    // An invitation goes by email, to the stack's Mailpit, and its link is
    // in no answer.
    const invitee = 'second-staff@example.test';
    const invited = await toAdmin('/v1/staff/invites', {
      token: staffSession.accessToken,
      body: { email: invitee, name: 'Bea Example', roleId: admin?.id },
    });
    expect(invited.status).toBe(201);
    const answer = await invited.text();
    expect(JSON.parse(answer)).toMatchObject({ delivery: 'sent' });
    const text = await lastEmailTo(
      invitee,
      'You are invited to join the HK team',
    );
    // The stack's STAFF_INVITE_LINK_BASE, in docker-compose.yml.
    const prefix = 'http://admin.hk.localhost/join#';
    const link = text
      // Email lines end with CRLF.
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length);
    expect(link).toBeDefined();
    expect(answer).not.toContain(link ?? '');
    const second = await toAdmin('/v1/staff/join/open', {
      body: { token: link },
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ email: invitee });

    // A merchant's session is no staff session, and a made-up token none.
    for (const notStaff of [accessToken, 'hks_not-a-session']) {
      const refused = await toAdmin('/v1/staff/roles', { token: notStaff });
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({
        code: 'STAFF_TOKEN_INVALID',
      });
    }
    expect((await toAdmin('/v1/staff/roles')).status).toBe(401);

    // Each gateway has its own routes: neither answers for the other.
    expect(
      (
        await toAdmin('/v1/sales/invoices', {
          token: staffSession.accessToken,
        })
      ).status,
    ).toBe(404);
    const viaMerchant = await through('/v1/staff/roles', {
      authorization: `Bearer ${staffSession.accessToken}`,
    });
    expect(viaMerchant.status).toBe(404);
  });
});
