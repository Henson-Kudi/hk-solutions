import { chromium, type Browser, type Page } from '@playwright/test';
import { giveFakePasskey } from '@hk/core/identity/application';
import { randomUUID } from 'node:crypto';
import { CORE_ME_ROUTES } from '@hk/contracts/core-api';
import { BILLING_STAFF_PERMISSIONS } from '@hk/core/billing/application';
import { CM_BOOK } from '@hk/core/billing/domain';
import { cmPack } from '@hk/country-packs/cm';
import { createDatabase, type Database } from '@hk/platform/db';
import { coreOnStack, lastCode } from './core-on-stack';
import { startStack, type Stack } from './stack';
import { serveWeb, type Web } from './web';

/**
 * Plan row 4.2 is done when a person signs in to the web app and switches
 * business. This test does it in a real browser, against the built app
 * and the Compose stack, with nothing faked between them: the sign-in,
 * the gateway's refresh cookie, the business's access and plan.
 *
 * The person, their passkey (an owner needs one, ADR 0094) and their two
 * businesses are made by core's own code, as no route makes them yet.
 * Every name, number and password is invented.
 */

const PASSWORD = 'Meadow46-violet'; // gitleaks:allow (made up for the tests)
/** The national part, as a person types it with Cameroon chosen. */
const NATIONAL = '671234590';
const PHONE = `+237${NATIONAL}`;

describe('the web app on the Compose stack (plan row 4.2)', () => {
  let stack: Stack | undefined;
  let database: Database | undefined;
  let web: Web | undefined;
  let browser: Browser | undefined;
  let page: Page;
  let boutiqueId: string;
  let atelierId: string;

  beforeAll(async () => {
    stack = startStack();
    database = createDatabase({ url: stack.coreDatabaseUrl, name: 'e2e' });
    const { core, sms } = coreOnStack(database);

    await core.billing.publishPriceBook({
      staff: {
        staffId: randomUUID(),
        permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
      },
      book: CM_BOOK,
    });

    const { userId } = await core.accounts.signUp({
      name: 'Bola Example',
      phone: PHONE,
      password: PASSWORD,
    });
    await core.accounts.verifyCode({ identifier: PHONE, code: lastCode(sms) });
    await giveFakePasskey(core.passkeys, userId);

    // One business with its books and a trial of Sales…
    const boutique = await core.onboarding.startBusiness({
      name: 'Bola Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678902B', tax_regime: 'real' },
      userId,
      country: cmPack.code,
    });
    boutiqueId = boutique.business.id;
    const scope = {
      tenantId: boutique.business.tenantId,
      businessId: boutiqueId,
    };
    const who = await core.access.authorize({ userId, businessId: boutiqueId });
    const actor = {
      userId,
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

    // …and one only just opened.
    const atelier = await core.onboarding.startBusiness({
      name: 'Bola Atelier',
      legalForm: 'sarl',
      registration: { niu: 'M012345678903C', tax_regime: 'real' },
      userId,
      country: cmPack.code,
    });
    atelierId = atelier.business.id;

    web = await serveWeb();
    browser = await chromium.launch();
    // A browser in Cameroon: the phone field starts at +237.
    const context = await browser.newContext({ locale: 'en-CM' });
    page = await context.newPage();
  }, 15 * 60_000);

  afterAll(async () => {
    try {
      await browser?.close();
      web?.stop();
      await database?.close();
    } finally {
      stack?.stop();
    }
  }, 5 * 60_000);

  const at = (path: string) => `${web?.url ?? ''}${path}`;
  const heading = (name: string) =>
    page.getByRole('heading', { level: 1, name, exact: true }).waitFor();

  it('sends a person who is not signed in to sign in', async () => {
    await page.goto(at('/'));
    await page.waitForURL(at('/sign-in'));
    await heading('Sign in');
  });

  it('signs in, and offers the two businesses', async () => {
    await page.getByRole('textbox', { name: /Phone number/ }).fill(NATIONAL);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await page.waitForURL(at('/businesses'));
    await heading('Choose a business');
    await page.getByRole('link', { name: /Bola Boutique/ }).waitFor();
    await page.getByRole('link', { name: /Bola Atelier/ }).waitFor();
  });

  it('opens a business, with the products its plan has', async () => {
    await page.getByRole('link', { name: /Bola Boutique/ }).click();

    await page.waitForURL(at(`/b/${boutiqueId}`));
    await heading('Bola Boutique');
    await page.getByRole('main').getByText('Sales').first().waitFor();
  });

  it('switches to the other business', async () => {
    await page
      .getByRole('button', { name: 'Bola Boutique: switch business' })
      .click();
    await page.getByRole('menuitemradio', { name: /Bola Atelier/ }).click();

    await page.waitForURL(at(`/b/${atelierId}`));
    await heading('Bola Atelier');
  });

  it('stays signed in on a reload, through the refresh cookie', async () => {
    await page.reload();
    await heading('Bola Atelier');
  });

  it('opens the business last opened, from the start page', async () => {
    await page.goto(at('/'));
    await page.waitForURL(at(`/b/${atelierId}`));
    await heading('Bola Atelier');
  });

  it('signs out, and a page opened next does not sign back in', async () => {
    await page.getByRole('button', { name: 'Your account' }).click();
    // The app shows sign-in at once; wait for the gateway's answer too, as
    // a new page cancels a request still on its way.
    const ended = page.waitForResponse(
      (answer) =>
        answer.request().method() === 'POST' &&
        new URL(answer.url()).pathname === `/v1${CORE_ME_ROUTES.signOut}`,
    );
    await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
    expect((await ended).status()).toBe(204);
    await page.waitForURL(at('/sign-in'));

    await page.goto(at(`/b/${boutiqueId}`));
    await page.waitForURL(at('/sign-in'));
    await heading('Sign in');
  });
});
