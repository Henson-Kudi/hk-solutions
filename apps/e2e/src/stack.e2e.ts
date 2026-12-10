import { randomBytes, randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_ME_ROUTES,
  myBusinesses,
  mySessions,
  sessionTokens,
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
import { PORTS, startStack, type Stack } from './stack';

/**
 * Plan row 3.11 is done when the Compose stack is up, every service says it
 * is ready, and the gateway refuses a route the business has not paid for
 * with 402. This test builds that stack from the apps' images and checks
 * all three, over HTTP, as a client would.
 *
 * Signing up needs a code sent to the person, and the stack sends no
 * messages yet; opening a business has no route yet. Until they do, the
 * person and the business are made by core's own code, run here against
 * the stack's database as core's own role, the way the onboarding journey
 * does. Signing in goes through the gateway, as a client's would. Every
 * name, number and password is invented.
 */

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const WRONG_PASSWORD = 'Lantern58-amber'; // gitleaks:allow (made up for the tests)
const PHONE = '+237600000199';

const local = (port: number, path: string): string =>
  `http://127.0.0.1:${port}${path}`;

describe('the Compose stack (plan row 3.11)', () => {
  let stack: Stack | undefined;
  let database: Database | undefined;
  let core: Core;
  let accessToken: string;
  let businessId: string;

  beforeAll(async () => {
    stack = startStack();
    database = createDatabase({ url: stack.coreDatabaseUrl, name: 'e2e' });
    const sms = createFakeSmsSender();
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
    accessToken = (
      await core.sessions.signInWithPassword({
        identifier: PHONE,
        password: PASSWORD,
      })
    ).accessToken;

    // They open a business, and take a trial of Sales: not of Purchases.
    const made = await core.onboarding.startBusiness({
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
      userId: signedUp.userId,
      country: cmPack.code,
    });
    businessId = made.business.id;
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
    const tokens = sessionTokens.parse(await signedIn.json());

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

  it('asks who is calling first: 401 without a token', async () => {
    const unknown = await through('/v1/purchases/orders', {
      'x-business-id': businessId,
    });
    expect(unknown.status).toBe(401);
  });
});
