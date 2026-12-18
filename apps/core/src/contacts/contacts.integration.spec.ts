import { randomUUID } from 'node:crypto';
import {
  CORE_ACCOUNT_ROUTES,
  CORE_AUTH_ROUTES,
  CORE_CONTACT_ROUTES,
  CORE_LEDGER_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  accountAdded,
  accountNumberingList,
  accountNumberingView,
  contactOpeningBalancePosted,
  contactPage,
  contactUpdated,
  contactView,
  duplicateList,
  journalPage,
  postingExceptionList,
  signedUp,
  type ContactView,
} from '@hk/contracts/core-api';
import { coreJournalPosted } from '@hk/contracts/events';
import { CONTACT_ERRORS } from '@hk/core/contacts/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The contacts over HTTP (ADR 0107), as the gateway forwards each request.
 * Core's real services on a real PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Lantern58-violet'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_CONTACT_ROUTES;
const ALL = [
  'contacts:view',
  'contacts:create',
  'contacts:update',
  'contacts:archive',
  'contacts:kyc',
  'contacts:configure',
  'contacts:opening_balance',
  'accounts:view',
  'accounts:create',
  'journals:view',
];

const at = (route: string, values: Record<string, string>): string =>
  route.replace(
    /:(contactId|role)/g,
    (_all, name: string) => values[name] ?? '',
  );

const customer = (name: string, extra: object = {}) => ({
  kind: 'person',
  name,
  roles: ['customer'],
  ...extra,
});

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the contacts', () => {
  let server: TestServer;
  let owner: { userId: string; sessionId: string };
  let scope: { tenantId: string; businessId: string };
  let main: string;
  let ids: Map<string, string>;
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
    const phone = `+2376000059${String(people).padStart(2, '0')}`;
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
    method: 'get' | 'post' | 'put' | 'patch',
    route: string,
    body?: object,
    options: {
      who?: { userId: string; sessionId: string };
      key?: string | null;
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
          ...scope,
          sessionId: who.sessionId,
          permissions: options.permissions ?? ALL,
        })}`,
      );
    if (method !== 'get' && options.key !== null) {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    return body === undefined ? call : call.send(body);
  };

  const create = async (
    fields: object,
    contactId = randomUUID(),
  ): Promise<ContactView> => {
    const answer = await send('post', ROUTES.contacts, { contactId, fields });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return contactView.parse(answer.body);
  };

  const acting = () => ({
    scope,
    actor: { userId: owner.userId, isOwner: true, permissions: [] },
  });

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

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    owner = await person('Ada Example');
    const { businesses, chart, locations, onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: owner.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    await onboarding.setUpBooks({ ...acting(), chart: { from: 'template' } });
    await businesses.completeSetupStep({ ...acting(), step: 'products' });
    main = (await locations.listBranches(acting()))[0]?.id ?? '';
    ids = new Map(
      (await chart.listAccounts(acting())).map(({ code, id }) => [code, id]),
    );
  }, 60_000);

  it('creates a contact once for its id, numbers its account, and shows it', async () => {
    const contactId = randomUUID();
    const fields = customer('Bea Example', {
      phones: [{ number: '677000001', label: 'Shop', whatsapp: true }],
    });
    const made = await create(fields, contactId);
    expect(made).toMatchObject({
      id: contactId,
      status: 'ACTIVE',
      name: 'Bea Example',
      phones: [{ number: '+237677000001', label: 'Shop', whatsapp: true }],
      accounts: [
        { role: 'customer', number: '411-00001', collectiveAccountId: null },
      ],
      kycHidden: false,
    });
    expect(made).not.toHaveProperty('fieldTimes');

    // The same command again, under another key: still one contact.
    expect(await create(fields, contactId)).toEqual(made);
    const other = await send('post', ROUTES.contacts, {
      contactId,
      fields: customer('Someone Else'),
    });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe(CONTACT_ERRORS.ID_TAKEN);

    const read = await send('get', at(ROUTES.contact, { contactId }));
    expect(contactView.parse(read.body)).toEqual(made);
    const missing = await send(
      'get',
      at(ROUTES.contact, { contactId: randomUUID() }),
    );
    expect(missing.status).toBe(404);
  });

  it('refuses a field it cannot read, naming it and not its value', async () => {
    const shape = await send('post', ROUTES.contacts, {
      contactId: randomUUID(),
      fields: { kind: 'person', name: 'Bea Example', roles: [] },
    });
    expect(shape.status).toBe(400);
    const phone = await send('post', ROUTES.contacts, {
      contactId: randomUUID(),
      fields: customer('Bea Example', {
        phones: [{ number: '12', label: null, whatsapp: false }],
      }),
    });
    expect(phone.status).toBe(422);
    expect(phone.body.code).toBe(CONTACT_ERRORS.FIELD_INVALID);
    expect(JSON.stringify(phone.body)).not.toContain('"12"');
  });

  it('lists contacts by name, a page at a time, by role and by name', async () => {
    for (const name of ['Dee', 'Abe', 'Cal', 'Bo']) {
      await create(customer(`${name} Example`));
    }
    await create({
      kind: 'organisation',
      name: 'Eko Supplies',
      roles: ['supplier'],
    });

    const first = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?limit=2`)).body,
    );
    expect(first.contacts.map(({ name }) => name)).toEqual([
      'Abe Example',
      'Bo Example',
    ]);
    expect(first.next).not.toBeNull();
    const second = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?limit=2&after=${first.next}`))
        .body,
    );
    expect(second.contacts.map(({ name }) => name)).toEqual([
      'Cal Example',
      'Dee Example',
    ]);
    const last = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?limit=2&after=${second.next}`))
        .body,
    );
    expect(last).toEqual({
      contacts: [expect.objectContaining({ name: 'Eko Supplies' })],
      next: null,
    });

    const suppliers = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?role=supplier`)).body,
    );
    expect(suppliers.contacts.map(({ name }) => name)).toEqual([
      'Eko Supplies',
    ]);
    const found = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?search=cal`)).body,
    );
    expect(found.contacts.map(({ name }) => name)).toEqual(['Cal Example']);
  });

  it('edits the fields sent, and keeps a later edit over an earlier one', async () => {
    const made = await create(customer('Bea Example'));
    const route = at(ROUTES.contact, { contactId: made.id });
    const later = await send('patch', route, {
      changes: {
        address: { line1: 'Rue 1', city: 'Douala' },
        notes: 'Pays at month end',
      },
      occurredAt: '2030-01-02T10:00:00.000Z',
    });
    expect(later.status).toBe(200);
    expect(contactUpdated.parse(later.body)).toMatchObject({
      contact: {
        address: { line1: 'Rue 1', city: 'Douala' },
        notes: 'Pays at month end',
        name: 'Bea Example',
      },
      changed: ['address', 'notes'],
      overruled: [],
    });

    // Made earlier on another device, it arrives after: the address stays.
    const earlier = await send('patch', route, {
      changes: {
        address: { line1: 'Rue 9', city: 'Yaoundé' },
        name: 'Bea N. Example',
      },
      occurredAt: '2030-01-01T10:00:00.000Z',
    });
    expect(contactUpdated.parse(earlier.body)).toMatchObject({
      contact: {
        address: { line1: 'Rue 1', city: 'Douala' },
        name: 'Bea N. Example',
      },
      changed: ['name'],
      overruled: ['address'],
    });

    const empty = await send('patch', route, { changes: {} });
    expect(empty.status).toBe(400);
  });

  it("keeps a contact's country, address and attention line, each written the way its country writes them (ADR 0116)", async () => {
    // In the business's country by default, with its address checked
    // against that country's format: the city is required there.
    const home = await create(customer('Bea Example'));
    const route = at(ROUTES.contact, { contactId: home.id });
    const noCity = await send('patch', route, {
      changes: { address: { line1: 'Rue 1' } },
    });
    expect([noCity.status, noCity.body.code, noCity.body.details]).toEqual([
      422,
      'ADDRESS_PART_REQUIRED',
      { part: 'city' },
    ]);

    // Abroad, in a country without a pack: any part, and a phone number
    // typed the local way is that country's. 555-01xx is kept for fiction.
    const abroad = await create(
      customer('Eko Example', {
        country: 'US',
        phones: [{ number: '(202) 555-0100', label: null, whatsapp: false }],
        address: { line1: '1 Example Road', postalCode: '00000' },
        attention: 'Accounts',
      }),
    );
    expect(abroad).toMatchObject({
      country: 'US',
      phones: [{ number: '+12025550100' }],
      address: { line1: '1 Example Road', postalCode: '00000' },
      attention: 'Accounts',
    });

    // Moved home, it needs its address in the home country's format.
    const abroadRoute = at(ROUTES.contact, { contactId: abroad.id });
    const moved = await send('patch', abroadRoute, {
      changes: { country: home.country },
    });
    expect([moved.status, moved.body.details]).toEqual([
      422,
      { field: 'address', reason: 'not_in_country_format', part: 'postalCode' },
    ]);
    const movedWithAddress = await send('patch', abroadRoute, {
      changes: {
        country: home.country,
        address: { line1: 'Rue 1', city: 'Douala' },
      },
    });
    expect(movedWithAddress.status).toBe(200);
    expect(contactUpdated.parse(movedWithAddress.body)).toMatchObject({
      contact: { country: home.country, address: { city: 'Douala' } },
      changed: ['country', 'address'],
    });
  });

  it('warns of possible duplicates without refusing, and needs no key to ask', async () => {
    const first = await create(
      customer('Bea Example', {
        phones: [{ number: '677000002', label: null, whatsapp: false }],
      }),
    );
    const answer = await send(
      'post',
      ROUTES.duplicates,
      {
        fields: {
          name: 'BÉA example',
          phones: [
            { number: '+237 677 00 00 02', label: null, whatsapp: false },
          ],
        },
      },
      { key: null },
    );
    expect(answer.status).toBe(200);
    expect(duplicateList.parse(answer.body)).toEqual({
      duplicates: [{ contactId: first.id, reasons: ['phone', 'name'] }],
    });
    const itself = await send(
      'post',
      ROUTES.duplicates,
      { fields: { name: 'Bea Example' }, exceptId: first.id },
      { key: null },
    );
    expect(duplicateList.parse(itself.body)).toEqual({ duplicates: [] });
    // Being like another is never a refusal.
    await create(customer('Bea Example'));
  });

  it('keeps the identity document from whoever may not see it', async () => {
    const kyc = {
      documentType: 'national_id',
      documentNumber: '000111222',
      issuedOn: '2024-05-01',
      expiresOn: null,
      documentFileIds: [],
      photoFileId: null,
    };
    const made = await create(customer('Bea Example', { kyc }));
    expect(made.kyc).toEqual(kyc);
    // A cashier sees contacts, and not identity documents.
    const cashier = await member('cashier');
    const read = await send(
      'get',
      at(ROUTES.contact, { contactId: made.id }),
      undefined,
      { who: cashier, permissions: ['contacts:view'] },
    );
    expect(read.body).toMatchObject({ kyc: null, kycHidden: true });
    expect(JSON.stringify(read.body)).not.toContain('000111222');
  });

  it('archives a contact, edits it no more, and restores it', async () => {
    const made = await create(customer('Bea Example'));
    const archived = await send(
      'post',
      at(ROUTES.archive, { contactId: made.id }),
    );
    expect(archived.status).toBe(200);
    expect(contactView.parse(archived.body).status).toBe('ARCHIVED');
    const listed = contactPage.parse((await send('get', ROUTES.contacts)).body);
    expect(listed.contacts).toEqual([]);
    const archivedOnes = contactPage.parse(
      (await send('get', `${ROUTES.contacts}?status=ARCHIVED`)).body,
    );
    expect(archivedOnes.contacts.map(({ id }) => id)).toEqual([made.id]);

    const edit = await send(
      'patch',
      at(ROUTES.contact, { contactId: made.id }),
      {
        changes: { attention: 'Accounts' },
      },
    );
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe(CONTACT_ERRORS.ARCHIVED);

    const restored = await send(
      'post',
      at(ROUTES.restore, { contactId: made.id }),
    );
    expect(contactView.parse(restored.body).status).toBe('ACTIVE');
  });

  it('numbers accounts from the prefix the business sets, keeping those given', async () => {
    const before = accountNumberingList.parse(
      (await send('get', ROUTES.numbering)).body,
    );
    expect(before.numbering).toEqual(
      expect.arrayContaining([
        { role: 'customer', prefix: null, effectivePrefix: '411' },
        { role: 'supplier', prefix: null, effectivePrefix: '401' },
      ]),
    );
    const first = await create(customer('Abe Example'));
    const set = await send(
      'put',
      at(ROUTES.numberingRole, { role: 'customer' }),
      { prefix: 'CL' },
    );
    expect(accountNumberingView.parse(set.body)).toEqual({
      role: 'customer',
      prefix: 'CL',
      effectivePrefix: 'CL',
    });
    const second = await create(customer('Bo Example'));
    expect(second.accounts[0]?.number).toBe('CL-00002');
    const kept = await send('get', at(ROUTES.contact, { contactId: first.id }));
    expect(contactView.parse(kept.body).accounts[0]?.number).toBe('411-00001');

    const bad = await send(
      'put',
      at(ROUTES.numberingRole, { role: 'customer' }),
      { prefix: 'C L' },
    );
    expect(bad.status).toBe(422);
    const unknown = await send(
      'put',
      at(ROUTES.numberingRole, { role: 'employee' }),
      { prefix: 'E' },
    );
    expect(unknown.status).toBe(400);
  });

  it('posts a customer’s sale to the collective account chosen for them', async () => {
    const added = await send('post', CORE_ACCOUNT_ROUTES.accounts, {
      code: '416',
      name: { en: 'Doubtful customers', fr: 'Clients douteux' },
      type: 'ASSET',
      subtype: 'AR',
    });
    expect(added.status).toBe(201);
    const doubtful = accountAdded.parse(added.body).account.id;
    const made = await create(customer('Bea Example'));
    const chosen = await send(
      'put',
      at(ROUTES.collective, { contactId: made.id, role: 'customer' }),
      { collectiveAccountId: doubtful },
    );
    expect(chosen.status).toBe(200);
    expect(contactView.parse(chosen.body).accounts[0]).toMatchObject({
      role: 'customer',
      collectiveAccountId: doubtful,
    });

    const sale = (contactId?: string) => ({
      eventId: randomUUID(),
      eventType: 'sales.invoice.issued',
      product: 'sales',
      documentType: 'sales.invoice',
      documentId: `INV-${randomUUID()}`,
      journalType: 'SALES' as const,
      documentDate: new Date().toISOString().slice(0, 10),
      currency: 'XAF',
      exchangeRate: '1',
      branchId: main,
      lines: [
        {
          kind: 'line.receivable',
          amount: '5000',
          ...(contactId === undefined ? {} : { contactId }),
        },
        { kind: 'line.revenue.goods', amount: '5000' },
      ],
    });
    const posted = await server.parts.core.ledger.postEvent({
      scope,
      intent: sale(made.id),
    });
    expect(posted).toMatchObject({ outcome: 'posted' });
    const today = new Date().toISOString().slice(0, 10);
    const page = journalPage.parse(
      (
        await send(
          'get',
          `${CORE_LEDGER_ROUTES.journals}?from=${today}&to=${today}`,
        )
      ).body,
    );
    expect(page.journals).toHaveLength(1);
    const { rows } = await server.schema.admin.query(
      `select account_id, contact_id from ${server.schema.name}.journal_lines
        where business_id = $1 and debit > 0`,
      [scope.businessId],
    );
    expect(rows).toEqual([{ account_id: doubtful, contact_id: made.id }]);

    // A receivable that names no customer is set aside, not posted.
    const unnamed = await server.parts.core.ledger.postEvent({
      scope,
      intent: sale(),
    });
    expect(unnamed).toMatchObject({
      outcome: 'exception',
      reason: 'contact_missing',
    });
    const exceptions = postingExceptionList.parse(
      (await send('get', CORE_LEDGER_ROUTES.exceptions)).body,
    );
    expect(exceptions.exceptions).toHaveLength(1);

    // Put back under the role's own account.
    const back = await send(
      'put',
      at(ROUTES.collective, { contactId: made.id, role: 'customer' }),
      { collectiveAccountId: null },
    );
    expect(contactView.parse(back.body).accounts[0]?.collectiveAccountId).toBe(
      null,
    );
    const notAsset = await send(
      'put',
      at(ROUTES.collective, { contactId: made.id, role: 'customer' }),
      { collectiveAccountId: ids.get('401') },
    );
    expect(notAsset.status).toBe(422);
  });

  it('records a contact’s opening balance once, as a journal', async () => {
    const made = await create(customer('Bea Example'));
    const body = {
      role: 'customer',
      amount: '75000',
      side: 'owed_to_us',
      offsetAccountId: ids.get('101'),
      branchId: main,
    };
    const route = at(ROUTES.openingBalance, { contactId: made.id });
    const first = await send('post', route, body);
    expect(first.status).toBe(200);
    const posted = contactOpeningBalancePosted.parse(first.body);
    expect(posted.replayed).toBe(false);
    const again = await send('post', route, body);
    expect(contactOpeningBalancePosted.parse(again.body)).toEqual({
      ...posted,
      replayed: true,
    });
    const notHeld = await send('post', route, { ...body, role: 'supplier' });
    expect(notHeld.status).toBe(422);
    expect(notHeld.body.code).toBe(CONTACT_ERRORS.ROLE_NOT_HELD);
  });

  it('records what people do to contacts in the audit trail, never their details', async () => {
    const made = await create(
      customer('Bea Example', {
        phones: [{ number: '677000003', label: null, whatsapp: false }],
      }),
    );
    await send('patch', at(ROUTES.contact, { contactId: made.id }), {
      changes: { address: { line1: 'Rue 1', city: 'Douala' } },
    });
    const { rows } = await server.schema.admin.query(
      `select action, entity_type, details from ${server.schema.name}.audit_events
        where business_id = $1 and entity_id = $2 order by occurred_at`,
      [scope.businessId, made.id],
    );
    expect(rows.map(({ action }) => action)).toEqual(['create', 'update']);
    const written = JSON.stringify(rows);
    for (const secret of ['677000003', 'Bea Example', 'Douala']) {
      expect(written).not.toContain(secret);
    }
  });

  it('is refused without the permission each route needs, from the token and from the role', async () => {
    const made = await create(customer('Bea Example'));
    const contactId = made.id;
    const requests: [
      'get' | 'post' | 'put' | 'patch',
      string,
      object | undefined,
      string,
    ][] = [
      ['get', ROUTES.contacts, undefined, 'contacts:view'],
      [
        'post',
        ROUTES.contacts,
        { contactId: randomUUID(), fields: customer('Cy Example') },
        'contacts:create',
      ],
      ['get', at(ROUTES.contact, { contactId }), undefined, 'contacts:view'],
      [
        'patch',
        at(ROUTES.contact, { contactId }),
        { changes: { attention: 'Accounts' } },
        'contacts:update',
      ],
      [
        'post',
        ROUTES.duplicates,
        { fields: { name: 'Bea Example' } },
        'contacts:view',
      ],
      [
        'post',
        at(ROUTES.archive, { contactId }),
        undefined,
        'contacts:archive',
      ],
      [
        'post',
        at(ROUTES.restore, { contactId }),
        undefined,
        'contacts:archive',
      ],
      [
        'put',
        at(ROUTES.collective, { contactId, role: 'customer' }),
        { collectiveAccountId: null },
        'contacts:configure',
      ],
      [
        'post',
        at(ROUTES.openingBalance, { contactId }),
        {
          role: 'customer',
          amount: '1',
          side: 'owed_to_us',
          offsetAccountId: randomUUID(),
          branchId: randomUUID(),
        },
        'contacts:opening_balance',
      ],
      ['get', ROUTES.numbering, undefined, 'contacts:view'],
      [
        'put',
        at(ROUTES.numberingRole, { role: 'customer' }),
        { prefix: null },
        'contacts:configure',
      ],
    ];
    const viewer = await member('viewer');
    for (const [method, route, body, needed] of requests) {
      const without = ALL.filter((one) => one !== needed);
      const fromToken = await send(method, route, body, {
        permissions: without,
      });
      expect([route, fromToken.status]).toEqual([route, 403]);
      if (needed !== 'contacts:view') {
        // The viewer's token says what the role allows: refused in the use case too.
        const fromRole = await send(method, route, body, {
          who: viewer,
          permissions: ALL,
        });
        expect([route, fromRole.status]).toEqual([route, 403]);
      }
    }
  });

  /** The numbers of the journals announced on core's outbox for the business (ADR 0113). */
  const announcedJournals = async (): Promise<string[]> => {
    const { rows } = await server.schema.admin.query(
      `select payload from ${server.schema.name}.outbox
        where business_id = $1 and topic = $2
        order by occurred_at, id`,
      [scope.businessId, coreJournalPosted.topic],
    );
    return rows.map((row) => String(row.payload.number));
  };

  // ⚑ ADR 0113: written before the code, merged marked it.failing.
  it('announces a contact’s opening balance once', async () => {
    const made = await create(customer('Bea Example'));
    const body = {
      role: 'customer',
      amount: '75000',
      side: 'owed_to_us',
      offsetAccountId: ids.get('101'),
      branchId: main,
    };
    const route = at(ROUTES.openingBalance, { contactId: made.id });
    const posted = contactOpeningBalancePosted.parse(
      (await send('post', route, body)).body,
    );
    await send('post', route, body);
    expect(await announcedJournals()).toEqual([posted.journalNumber]);
  });
});
