import { createHash, randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_CONTACT_ROUTES,
  CORE_DOCUMENTS_ROUTES,
  CORE_FILES_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  contactView,
  fileView,
  signedUp,
  type FileView,
} from '@hk/contracts/core-api';
import { giveFakePasskey } from '@hk/core/identity/application';
import {
  acquireObjectStore,
  objectStoreAvailable,
  postgresTestUrl,
  type StartedObjectStore,
} from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import {
  startTestServer,
  testFileStorageIn,
  type TestServer,
} from '../testing/test-server';

/**
 * Files over HTTP (ADR 0112), as the gateway forwards each request: an
 * upload streamed to the object store, what a file is for its uploader,
 * and the bytes read only through what owns them. Core's real services on
 * a real PostgreSQL and a real S3-compatible store. Needs
 * HK_TEST_DATABASE_URL, and HK_TEST_S3_ENDPOINT or HK_TEST_CONTAINERS=1
 * (CI starts a store).
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithStore =
  adminUrl && objectStoreAvailable() ? describe : describe.skip;
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Marble47-orchard'; // gitleaks:allow (made up for the tests)
const NIU = 'M012345678901A';
const ALL = [
  'documents:view',
  'documents:configure',
  'contacts:view',
  'contacts:create',
  'contacts:kyc',
];

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** The start and end of a PDF: enough to be one by its bytes. */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n',
);

const at = (route: string, values: Record<string, string>): string =>
  route.replace(/:([a-zA-Z]+)/g, (_all, name: string) => values[name] ?? '');

type Who = { userId: string; sessionId: string };
type Scope = { tenantId: string; businessId: string };

const harness = () => {
  const state: { server: TestServer; people: number } = {
    server: undefined as unknown as TestServer,
    people: 0,
  };
  const http = () => request(state.server.app.getHttpServer());

  const person = async (name: string): Promise<Who> => {
    state.people += 1;
    const phone = `+2376000064${String(state.people).padStart(2, '0')}`;
    const token = await state.server.gateway.serviceToken({
      audience: 'core',
      scopes: [GATEWAY_FORWARD_SCOPE],
    });
    const made = await http()
      .post(CORE_AUTH_ROUTES.signUp)
      .set('Authorization', `Bearer ${token}`)
      .send({ name, phone, password: PASSWORD });
    await http()
      .post(CORE_AUTH_ROUTES.verifyCode)
      .set('Authorization', `Bearer ${token}`)
      .send({ identifier: phone, code: lastCodeOf(state.server) });
    const { userId } = signedUp.parse(made.body);
    await giveFakePasskey(state.server.parts.core.passkeys, userId);
    return { userId, sessionId: randomUUID() };
  };

  const startBusiness = async (who: Who): Promise<Scope> => {
    const { businesses, onboarding } = state.server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: who.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: NIU, tax_regime: 'real' },
    });
    const made = { tenantId: business.tenantId, businessId: business.id };
    const asOwner = {
      scope: made,
      actor: { userId: who.userId, isOwner: true, permissions: [] },
    };
    await onboarding.setUpBooks({ ...asOwner, chart: { from: 'template' } });
    await businesses.completeSetupStep({ ...asOwner, step: 'products' });
    return made;
  };

  const tokenOf = (who: Who, scope: Scope, permissions = ALL) =>
    state.server.gateway.userToken({
      audience: 'core',
      userId: who.userId,
      ...scope,
      sessionId: who.sessionId,
      permissions,
    });

  const upload = async (
    who: Who,
    scope: Scope,
    query: string,
    contentType: string,
    bytes: Buffer,
  ) =>
    http()
      .post(`${CORE_FILES_ROUTES.files}?${query}`)
      .set('Authorization', `Bearer ${await tokenOf(who, scope)}`)
      .set('Content-Type', contentType)
      .send(bytes);

  return { state, http, person, startBusiness, tokenOf, upload };
};

describe('test setup', () => {
  it('has a PostgreSQL and an object store to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
      expect(objectStoreAvailable()).toBe(true);
    }
  });
});

describeWithStore('files', () => {
  const { state, http, person, startBusiness, tokenOf, upload } = harness();
  let owner: Who;
  let scope: Scope;

  const get = async (
    route: string,
    options: { who?: Who; in?: Scope; permissions?: string[] } = {},
  ) =>
    http()
      .get(route)
      .set(
        'Authorization',
        `Bearer ${await tokenOf(options.who ?? owner, options.in ?? scope, options.permissions)}`,
      )
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => done(null, Buffer.concat(chunks)));
      });

  const json = (body: unknown): unknown => JSON.parse(String(body));

  const uploaded = async (
    query: string,
    contentType: string,
    bytes: Buffer,
  ): Promise<FileView> => {
    const answer = await upload(owner, scope, query, contentType, bytes);
    if (answer.status !== 201) {
      throw new Error(`${answer.status} ${JSON.stringify(answer.body)}`);
    }
    return fileView.parse(answer.body);
  };

  const member = async (key: string): Promise<Who> => {
    const { access } = state.server.parts.core;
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

  const setLogo = async (
    logoFileId: string | null,
    stampFileId: string | null = null,
  ) => {
    const answer = await http()
      .put(CORE_DOCUMENTS_ROUTES.style)
      .set('Authorization', `Bearer ${await tokenOf(owner, scope)}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        version: 0,
        style: {
          accentColour: '#0f766e',
          logoFileId,
          stampFileId,
          footer: null,
          paymentInstructions: null,
          receiptPaper: '80mm',
        },
      });
    if (answer.status !== 200) {
      throw new Error(`${answer.status} ${JSON.stringify(answer.body)}`);
    }
  };

  let store: StartedObjectStore;

  beforeAll(async () => {
    store = (await acquireObjectStore()) as StartedObjectStore;
    const fileStorage = await testFileStorageIn(store);
    state.server = await startTestServer(adminUrl as string, {
      settings: (settings) => ({ ...settings, fileStorage }),
    });
  }, 180_000);

  afterAll(async () => {
    await state.server?.stop();
    await store?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    scope = await startBusiness(owner);
  }, 60_000);

  it('stores an upload, with its real type, its size and its hash, and shows its uploader what it is', async () => {
    const file = await uploaded(
      'purpose=image&name=..%2F..%2FShop%20logo.exe',
      'image/png',
      PNG,
    );
    expect(file).toEqual({
      id: expect.any(String),
      purpose: 'image',
      // The path is dropped, and the extension is the real type's.
      name: 'Shop logo.png',
      contentType: 'image/png',
      size: PNG.length,
      sha256: createHash('sha256').update(PNG).digest('hex'),
      createdAt: expect.any(String),
    });
    const seen = await get(at(CORE_FILES_ROUTES.file, { fileId: file.id }));
    expect(seen.status).toBe(200);
    expect(fileView.parse(json(seen.body))).toEqual(file);
  });

  it('shows what a file is to no one but its uploader', async () => {
    const file = await uploaded('purpose=image', 'image/png', PNG);
    const route = at(CORE_FILES_ROUTES.file, { fileId: file.id });
    // Another member of the same business, even its manager.
    const manager = await member('manager');
    expect((await get(route, { who: manager })).status).toBe(404);
    // The owner of another business.
    const stranger = await person('Di Example');
    const theirs = await startBusiness(stranger);
    expect((await get(route, { who: stranger, in: theirs })).status).toBe(404);
    // No route gives the bytes by id.
    expect((await get(`${route}/content`)).status).toBe(404);
  });

  it('refuses a file whose bytes are not its type, a type never taken, and a purpose a person may not use', async () => {
    const mismatch = await upload(
      owner,
      scope,
      'purpose=image',
      'image/png',
      PDF,
    );
    expect(mismatch.status).toBe(415);
    expect(mismatch.body.code).toBe('FILE_TYPE_MISMATCH');

    const svg = await upload(
      owner,
      scope,
      'purpose=image',
      'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    );
    expect(svg.status).toBe(415);
    expect(svg.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

    const pdfAsImage = await upload(
      owner,
      scope,
      'purpose=image',
      'application/pdf',
      PDF,
    );
    expect(pdfAsImage.status).toBe(415);

    const empty = await upload(
      owner,
      scope,
      'purpose=image',
      'image/png',
      Buffer.alloc(0),
    );
    expect(empty.status).toBe(422);
    expect(empty.body.code).toBe('FILE_EMPTY');

    expect(
      (
        await upload(
          owner,
          scope,
          'purpose=import',
          'text/csv',
          Buffer.from('a,b\n'),
        )
      ).status,
    ).toBe(400);
  });

  it('stops an upload past its limit, and keeps nothing of it', async () => {
    // An image may be 5 MB. This one is a PNG by its first bytes, and longer.
    const large = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    const answer = await upload(
      owner,
      scope,
      'purpose=image',
      'image/png',
      large,
    ).catch((error: { code?: string }) => error);
    // The server answers before reading the rest; a client may see the
    // connection closed instead of the answer.
    if ('status' in answer) {
      expect(answer.status).toBe(413);
      expect((answer as { body: { code: string } }).body.code).toBe(
        'FILE_TOO_LARGE',
      );
    } else {
      expect(['EPIPE', 'ECONNRESET']).toContain(answer.code);
    }
    const kept = await state.server.schema.admin.query(
      `select status from ${state.server.schema.name}.files where business_id = $1`,
      [scope.businessId],
    );
    expect(kept.rows).toEqual([]);
  });

  it('gives the logo to whoever may see the style, and shows it on the sample', async () => {
    const logo = get(CORE_DOCUMENTS_ROUTES.styleLogo);
    expect((await logo).status).toBe(404);

    const file = await uploaded(
      'purpose=image&name=logo.png',
      'image/png',
      PNG,
    );
    await setLogo(file.id);

    const read = await get(CORE_DOCUMENTS_ROUTES.styleLogo);
    expect(read.status).toBe(200);
    expect(Buffer.compare(read.body as Buffer, PNG)).toBe(0);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['content-disposition']).toBe(
      `inline; filename="logo.png"; filename*=UTF-8''logo.png`,
    );
    expect(read.headers['x-content-type-options']).toBe('nosniff');
    expect(read.headers['content-security-policy']).toBe(
      "default-src 'none'; sandbox",
    );
    expect(read.headers['cache-control']).toBe('private, no-store');

    // The viewer may see the style; the cashier may not.
    const viewer = await member('viewer');
    expect(
      (
        await get(CORE_DOCUMENTS_ROUTES.styleLogo, {
          who: viewer,
          permissions: ['documents:view'],
        })
      ).status,
    ).toBe(200);
    const cashier = await member('cashier');
    expect(
      (
        await get(CORE_DOCUMENTS_ROUTES.styleLogo, {
          who: cashier,
          permissions: ['documents:view'],
        })
      ).status,
    ).toBe(403);

    const page = await get(
      `${CORE_DOCUMENTS_ROUTES.stylePreview}?type=invoice`,
    );
    expect(page.status).toBe(200);
    expect(String(page.body)).toContain(
      `data:image/png;base64,${PNG.toString('base64')}`,
    );
  });

  it('gives the company stamp to whoever may see the style, and prints it on a full page only (ADR 0117)', async () => {
    expect((await get(CORE_DOCUMENTS_ROUTES.styleStamp)).status).toBe(404);

    const file = await uploaded(
      'purpose=image&name=stamp.png',
      'image/png',
      PNG,
    );
    await setLogo(null, file.id);

    const read = await get(CORE_DOCUMENTS_ROUTES.styleStamp);
    expect(read.status).toBe(200);
    expect(Buffer.compare(read.body as Buffer, PNG)).toBe(0);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['content-security-policy']).toBe(
      "default-src 'none'; sandbox",
    );
    const cashier = await member('cashier');
    expect(
      (
        await get(CORE_DOCUMENTS_ROUTES.styleStamp, {
          who: cashier,
          permissions: ['documents:view'],
        })
      ).status,
    ).toBe(403);

    const image = `data:image/png;base64,${PNG.toString('base64')}`;
    const invoice = await get(
      `${CORE_DOCUMENTS_ROUTES.stylePreview}?type=invoice`,
    );
    expect(String(invoice.body)).toContain(
      `<div class="company-stamp"><img alt="" src="${image}"></div>`,
    );
    const receipt = await get(
      `${CORE_DOCUMENTS_ROUTES.stylePreview}?type=receipt`,
    );
    expect(receipt.status).toBe(200);
    expect(String(receipt.body)).not.toContain(image);
  });

  it('gives an identity document only through its contact, to whoever may see the KYC', async () => {
    const scan = await uploaded(
      'purpose=attachment&name=id-card.pdf',
      'application/pdf',
      PDF,
    );
    const other = await uploaded('purpose=image', 'image/png', PNG);
    const contactId = randomUUID();
    const made = await http()
      .post(CORE_CONTACT_ROUTES.contacts)
      .set('Authorization', `Bearer ${await tokenOf(owner, scope)}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        contactId,
        fields: {
          kind: 'person',
          name: 'Bea Example',
          roles: ['customer'],
          kyc: {
            documentType: 'national_id',
            documentNumber: '000111222',
            issuedOn: '2024-05-01',
            expiresOn: null,
            documentFileIds: [scan.id],
            photoFileId: null,
          },
        },
      });
    expect(made.status).toBe(201);
    expect(contactView.parse(made.body).kyc?.documentFileIds).toEqual([
      scan.id,
    ]);

    const route = (fileId: string) =>
      at(CORE_CONTACT_ROUTES.kycFile, { contactId, fileId });
    const read = await get(route(scan.id));
    expect(read.status).toBe(200);
    expect(Buffer.compare(read.body as Buffer, PDF)).toBe(0);
    expect(read.headers['content-type']).toBe('application/pdf');
    expect(read.headers['content-disposition']).toMatch(
      /^attachment; filename="id-card.pdf"/,
    );

    // A file of the business that the KYC does not name.
    expect((await get(route(other.id))).status).toBe(404);
    // Without contacts:kyc in the token.
    expect(
      (await get(route(scan.id), { permissions: ['contacts:view'] })).status,
    ).toBe(403);
    // A cashier, whose role does not see KYC, whatever the token says.
    const cashier = await member('cashier');
    expect(
      (
        await get(route(scan.id), {
          who: cashier,
          permissions: ['contacts:view', 'contacts:kyc'],
        })
      ).status,
    ).toBe(404);
  });
});

describeWithPostgres('files without an object store', () => {
  const { state, person, startBusiness, upload } = harness();

  beforeAll(async () => {
    state.server = await startTestServer(adminUrl as string, {
      settings: (settings) => ({ ...settings, fileStorage: null }),
    });
  }, 120_000);

  afterAll(async () => {
    await state.server?.stop();
  });

  it('answers an upload 503, to be tried again later', async () => {
    const owner = await person('Ada Example');
    const scope = await startBusiness(owner);
    const answer = await upload(
      owner,
      scope,
      'purpose=image',
      'image/png',
      PNG,
    );
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe('FILES_UNAVAILABLE');
  }, 60_000);
});
