import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_BRANCH_ROUTES,
  CORE_DOCUMENTS_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  branchList,
  documentStyleView,
  seriesOverview,
  seriesView,
  signedUp,
} from '@hk/contracts/core-api';
import { DOCUMENT_ERRORS } from '@hk/core/documents/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * How documents are numbered and how they look, over HTTP (ADR 0111), as
 * the gateway forwards each request. Core's real services on a real
 * PostgreSQL. Needs HK_TEST_DATABASE_URL; the PDF is made by the real
 * Gotenberg when HK_TEST_GOTENBERG_URL is set, and answers 503 otherwise.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;
const gotenberg = process.env['HK_TEST_GOTENBERG_URL'];

const PASSWORD = 'Juniper58-lantern'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_DOCUMENTS_ROUTES;
const ALL = ['documents:view', 'documents:configure'];
const NIU = 'M012345678901A';

const at = (route: string, values: Record<string, string>): string =>
  route.replace(/:([a-zA-Z]+)/g, (_all, name: string) => values[name] ?? '');

const STYLE = {
  accentColour: '#0f766e',
  logoFileId: null,
  stampFileId: null,
  footer: 'Merci de votre confiance.',
  paymentInstructions: 'Mobile money: 600 00 00 00',
  receiptPaper: '58mm',
};

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('document numbering and style', () => {
  let server: TestServer;
  let owner: { userId: string; sessionId: string };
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

  const person = async (name: string) => {
    people += 1;
    const phone = `+2376000063${String(people).padStart(2, '0')}`;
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
    return { userId, sessionId: randomUUID() };
  };

  const send = async (
    method: 'get' | 'put',
    route: string,
    body?: object,
    options: {
      who?: { userId: string; sessionId: string };
      in?: { tenantId: string; businessId: string };
      permissions?: string[];
    } = {},
  ) => {
    const who = options.who ?? owner;
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who.userId,
          ...(options.in ?? scope),
          sessionId: who.sessionId,
          permissions: options.permissions ?? ALL,
        })}`,
      );
    if (method !== 'get') call.set('Idempotency-Key', randomUUID());
    return body === undefined ? call : call.send(body);
  };

  /** Sends, and insists on the status expected. */
  const expectStatus = async (
    status: number,
    ...args: Parameters<typeof send>
  ) => {
    const answer = await send(...args);
    if (answer.status !== status) {
      throw new Error(
        `${args[0]} ${args[1]}: ${answer.status} ${JSON.stringify(answer.body)}`,
      );
    }
    return answer.body as unknown;
  };

  const startBusiness = async (
    who: { userId: string },
    taxRegime: 'real' | 'igs' = 'real',
  ) => {
    const { businesses, onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: who.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: NIU, tax_regime: taxRegime },
    });
    const made = { tenantId: business.tenantId, businessId: business.id };
    // Open, so that its members may come in.
    const asOwner = {
      scope: made,
      actor: { userId: who.userId, isOwner: true, permissions: [] },
    };
    await onboarding.setUpBooks({ ...asOwner, chart: { from: 'template' } });
    await businesses.completeSetupStep({ ...asOwner, step: 'products' });
    return made;
  };

  const member = async (key: string) => {
    const { access } = server.parts.core;
    const asOwner = { scope, actorUserId: owner.userId };
    const who = await person('Cy Example');
    const roles = await access.listRoles(asOwner);
    await access.addMember({
      ...asOwner,
      userId: who.userId,
      roleId: roles.find((role) => role.key === key)?.id ?? '',
      branchIds: null,
    });
    return who;
  };

  const preview = (query: string, options: Parameters<typeof send>[3] = {}) =>
    send('get', `${ROUTES.stylePreview}?${query}`, undefined, options);

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    scope = await startBusiness(owner);
  }, 60_000);

  it('lists the defaults until a series is set, then the series, business-wide and for a branch', async () => {
    const before = seriesOverview.parse(
      await expectStatus(200, 'get', ROUTES.series),
    );
    expect(before.series).toEqual([]);
    expect(before.defaults).toContainEqual({
      documentType: 'sales.invoice',
      format: 'INV-{######}',
      resets: 'never',
    });
    expect(before.defaults).toContainEqual({
      documentType: 'sales.receipt',
      format: 'REC-{YYYY}-{######}',
      resets: 'yearly',
    });

    const invoices = at(ROUTES.seriesOfType, { documentType: 'sales.invoice' });
    const set = seriesView.parse(
      await expectStatus(200, 'put', invoices, {
        branchId: null,
        format: 'FA-{######}',
        resets: 'never',
      }),
    );
    expect(set).toMatchObject({ format: 'FA-{######}', version: 1 });

    const { branches } = branchList.parse(
      await expectStatus(200, 'get', CORE_BRANCH_ROUTES.branches),
    );
    const receipts = at(ROUTES.seriesOfType, { documentType: 'sales.receipt' });
    await expectStatus(200, 'put', receipts, {
      branchId: branches[0].id,
      format: 'REC-{BR}-{YYYY}-{#####}',
      resets: 'yearly',
    });

    const after = seriesOverview.parse(
      await expectStatus(200, 'get', ROUTES.series),
    );
    expect(
      after.series.map(({ documentType, branchId, format }) => ({
        documentType,
        branchId,
        format,
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          documentType: 'sales.invoice',
          branchId: null,
          format: 'FA-{######}',
        },
        {
          documentType: 'sales.receipt',
          branchId: branches[0].id,
          format: 'REC-{BR}-{YYYY}-{#####}',
        },
      ]),
    );

    // A change carries the version seen; one made since is not overwritten.
    await expectStatus(200, 'put', invoices, {
      branchId: null,
      format: 'FAC-{######}',
      resets: 'never',
      version: 1,
    });
    const stale = await send('put', invoices, {
      branchId: null,
      format: 'F-{######}',
      resets: 'never',
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(DOCUMENT_ERRORS.CHANGED_MEANWHILE);
  });

  it('keeps what the law says of a series, and refuses a format that is not one', async () => {
    const invoices = at(ROUTES.seriesOfType, { documentType: 'sales.invoice' });
    // Cameroon numbers invoices in one sequence that never restarts.
    const restarting = await send('put', invoices, {
      branchId: null,
      format: 'INV-{YYYY}-{######}',
      resets: 'yearly',
    });
    expect(restarting.status).toBe(422);
    expect(restarting.body.code).toBe(DOCUMENT_ERRORS.SERIES_LEGAL);

    const noSequence = await send('put', invoices, {
      branchId: null,
      format: 'INV-',
      resets: 'never',
    });
    expect(noSequence.status).toBe(422);
    expect(noSequence.body.code).toBe(DOCUMENT_ERRORS.FIELD_INVALID);

    // A branch the business does not have.
    const unknownBranch = await send('put', invoices, {
      branchId: randomUUID(),
      format: 'INV-{BR}-{######}',
      resets: 'never',
    });
    expect(unknownBranch.status).toBe(422);
    expect(unknownBranch.body.details).toMatchObject({ field: 'branchId' });

    // The shape is checked before anything else.
    const badType = await send(
      'put',
      at(ROUTES.seriesOfType, { documentType: 'Invoices' }),
      { branchId: null, format: 'INV-{######}', resets: 'never' },
    );
    expect(badType.status).toBe(400);
  });

  it('gives the default style until one is saved, then saves it at its version', async () => {
    expect(
      documentStyleView.parse(await expectStatus(200, 'get', ROUTES.style)),
    ).toEqual({
      accentColour: '#1F2937',
      logoFileId: null,
      stampFileId: null,
      footer: null,
      paymentInstructions: null,
      receiptPaper: '80mm',
      version: 0,
    });

    const saved = documentStyleView.parse(
      await expectStatus(200, 'put', ROUTES.style, {
        version: 0,
        style: STYLE,
      }),
    );
    expect(saved).toEqual({ ...STYLE, accentColour: '#0F766E', version: 1 });
    expect(
      documentStyleView.parse(await expectStatus(200, 'get', ROUTES.style)),
    ).toEqual(saved);

    const stale = await send('put', ROUTES.style, {
      version: 0,
      style: { ...STYLE, footer: null },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(DOCUMENT_ERRORS.CHANGED_MEANWHILE);

    // A logo must be a stored image of the business.
    const noLogo = await send('put', ROUTES.style, {
      version: 1,
      style: { ...STYLE, logoFileId: randomUUID() },
    });
    expect(noLogo.status).toBe(422);
    expect(noLogo.body.details).toMatchObject({
      field: 'logoFileId',
      reason: 'not_found',
    });

    // The change is in the business's audit trail, without the texts.
    const { rows } = await server.schema.admin.query(
      `select details from ${server.schema.name}.audit_events
        where business_id = $1 and entity_type = 'core.document_style'`,
      [scope.businessId],
    );
    const [row] = rows as { details: { changed: string[] } }[];
    expect(row.details.changed).toEqual(
      expect.arrayContaining(['accentColour', 'footer']),
    );
    expect(JSON.stringify(row.details)).not.toContain('Merci');
  });

  it("previews an invoice in the business's style, numbering, legal mentions and tax, stamped SAMPLE", async () => {
    await expectStatus(200, 'put', ROUTES.style, { version: 0, style: STYLE });
    await expectStatus(
      200,
      'put',
      at(ROUTES.seriesOfType, { documentType: 'sales.invoice' }),
      { branchId: null, format: 'FA-{######}', resets: 'never' },
    );

    const page = await preview('type=invoice&locale=fr');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['cache-control']).toBe('no-store');
    const html = page.text;
    expect(html).toContain('SPÉCIMEN');
    expect(html).toContain('Facture');
    expect(html).toContain('FA-000001');
    // What Cameroon's law makes a VAT taxpayer's invoice show.
    expect(html).toContain(NIU);
    // The pack's standard VAT and its additional council tax.
    expect(html).toContain('19,25');
    expect(html).toContain('#0F766E');
    expect(html).toContain('Merci de votre confiance.');
    expect(html).toContain('aucune valeur');

    // A receipt, on the till's paper, in English.
    const receipt = await preview('type=receipt');
    expect(receipt.status).toBe(200);
    expect(receipt.text).toContain('SAMPLE');
    expect(receipt.text).toMatch(/REC-\d{4}-000001/);
    expect(receipt.text).toContain('width: 54mm');
  });

  it("prints the seller block from the stored details: a branch's own, else the business's (ADR 0117)", async () => {
    const { details } = server.parts.core;
    const asOwner = {
      scope,
      actor: { userId: owner.userId, isOwner: true, permissions: [] },
    };
    const { branches } = branchList.parse(
      await expectStatus(200, 'get', CORE_BRANCH_ROUTES.branches),
    );
    const branchId = branches[0]?.id ?? '';

    // Nothing stored yet: the name and the registration numbers only.
    const bare = await preview('type=invoice&locale=fr');
    expect(bare.text).toContain('Ada Boutique');
    expect(bare.text).not.toContain('Akwa');

    await details.changeBusinessDetails({
      ...asOwner,
      changes: {
        address: {
          line1: 'Rue 1.234',
          area: 'Akwa',
          city: 'Douala',
          poBox: '4321',
        },
        phone: '677 23 45 12',
        email: 'contact@example.test',
        website: 'example.test',
      },
    });

    // The business's, written the way Cameroon writes an address.
    const business = (await preview('type=invoice&locale=fr')).text;
    for (const line of [
      'Rue 1.234',
      'Akwa',
      'B.P. 4321, Douala',
      '+237 6 77 23 45 12',
      'contact@example.test',
      'example.test',
    ]) {
      expect(business).toContain(line);
    }
    expect(business).not.toContain('https://');

    // A branch without its own address prints the business's.
    const inherited = (
      await preview(`type=invoice&locale=fr&branchId=${branchId}`)
    ).text;
    expect(inherited).toContain('B.P. 4321, Douala');

    // Its own address and phone, once set; the email stays the business's.
    await details.changeBranchDetails({
      ...asOwner,
      branchId,
      changes: {
        address: { line1: 'Avenue 5', city: 'Yaoundé' },
        phone: '699 00 00 01',
      },
    });
    const own = (await preview(`type=invoice&locale=fr&branchId=${branchId}`))
      .text;
    expect(own).toContain('Avenue 5');
    expect(own).toContain('+237 6 99 00 00 01');
    expect(own).not.toContain('Douala');
    expect(own).toContain('contact@example.test');

    // A branch that is not the business's is not found.
    expect(
      (await preview(`type=invoice&branchId=${randomUUID()}`)).status,
    ).toBe(404);
  });

  it('previews a business outside VAT with no tax and no VAT mentions', async () => {
    const outside = await person('Bo Example');
    const theirs = await startBusiness(outside, 'igs');
    const page = await preview('type=invoice', { who: outside, in: theirs });
    expect(page.status).toBe(200);
    expect(page.text).toContain('SAMPLE');
    expect(page.text).not.toContain('19.25');
    expect(page.text).not.toContain(NIU);
  });

  it('makes the sample a PDF with the PDF service, and answers 503 without it', async () => {
    const answer = await http()
      .get(`${ROUTES.stylePreview}?type=invoice&format=pdf`)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: owner.userId,
          ...scope,
          sessionId: owner.sessionId,
          permissions: ALL,
        })}`,
      )
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      });
    if (gotenberg) {
      expect(answer.status).toBe(200);
      expect(answer.headers['content-type']).toBe('application/pdf');
      expect((answer.body as Buffer).subarray(0, 5).toString('latin1')).toBe(
        '%PDF-',
      );
    } else {
      expect(answer.status).toBe(503);
      expect(JSON.parse((answer.body as Buffer).toString('utf8')).code).toBe(
        DOCUMENT_ERRORS.PDF_UNAVAILABLE,
      );
    }
  }, 60_000);

  it('lets whoever may see documents read them, and only whoever sets them change them', async () => {
    // A viewer reads, and changes nothing.
    const viewer = await member('viewer');
    await expectStatus(200, 'get', ROUTES.style, undefined, {
      who: viewer,
      permissions: ['documents:view'],
    });
    expect((await preview('type=invoice', { who: viewer })).status).toBe(200);
    // Even with a token that says otherwise, the role decides.
    const forged = await send(
      'put',
      ROUTES.style,
      { version: 0, style: STYLE },
      { who: viewer, permissions: ALL },
    );
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe(DOCUMENT_ERRORS.ACCESS_DENIED);

    // A cashier has no documents:view (ADR 0111): not even the preview.
    const cashier = await member('cashier');
    for (const route of [
      ROUTES.series,
      ROUTES.style,
      `${ROUTES.stylePreview}?type=receipt`,
    ]) {
      expect(
        (await send('get', route, undefined, { who: cashier })).status,
      ).toBe(403);
    }

    // An accountant sets them.
    const accountant = await member('accountant');
    await expectStatus(
      200,
      'put',
      ROUTES.style,
      { version: 0, style: STYLE },
      { who: accountant },
    );
  });

  it("never shows or changes another business's settings", async () => {
    await expectStatus(200, 'put', ROUTES.style, { version: 0, style: STYLE });
    const stranger = await person('Bo Example');
    const theirs = await startBusiness(stranger);
    const asStranger = { who: stranger, in: theirs };
    expect(
      documentStyleView.parse(
        await expectStatus(200, 'get', ROUTES.style, undefined, asStranger),
      ).version,
    ).toBe(0);
    // A token for a business they are not in.
    const intruding = await send('get', ROUTES.style, undefined, {
      who: stranger,
    });
    expect(intruding.status).toBe(403);
  });
});
