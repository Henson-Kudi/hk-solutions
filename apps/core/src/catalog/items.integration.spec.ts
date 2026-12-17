import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_CATALOG_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  attributeView,
  itemLookup,
  itemPage,
  itemUpdated,
  itemView,
  signedUp,
  valueView,
  variantList,
  variantPreview,
  variantView,
  type ItemView,
} from '@hk/contracts/core-api';
import { CATALOG_ERRORS } from '@hk/core/catalog/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The catalog's items and variants over HTTP (ADR 0110), as the gateway
 * forwards each request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number, code and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Saffron27-harbour'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_CATALOG_ROUTES;
const ALL = [
  'catalog:view',
  'catalog:configure',
  'catalog:create',
  'catalog:update',
  'catalog:archive',
];

const at = (route: string, values: Record<string, string>): string =>
  route.replace(/:([a-zA-Z]+)/g, (_all, name: string) => values[name] ?? '');

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the catalog items', () => {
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
    const phone = `+2376000062${String(people).padStart(2, '0')}`;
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
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    route: string,
    body?: object,
    options: {
      who?: { userId: string; sessionId: string };
      in?: { tenantId: string; businessId: string };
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
          ...(options.in ?? scope),
          sessionId: who.sessionId,
          permissions: options.permissions ?? ALL,
        })}`,
      );
    if (method !== 'get' && options.key !== null) {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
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
      registration: { niu: 'M012345678901A', tax_regime: taxRegime },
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

  const newItem = async (
    fields: object,
    itemId = randomUUID(),
    options: Parameters<typeof send>[3] = {},
  ): Promise<ItemView> =>
    itemView.parse(
      await expectStatus(
        201,
        'post',
        ROUTES.items,
        { itemId, fields },
        options,
      ),
    );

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

  it('creates goods once for their id, with a made-up code, the pack tax code proposed, and packagings', async () => {
    const itemId = randomUUID();
    const fields = {
      name: 'Kora K3 phone',
      price: '85000',
      cost: '60000',
      barcode: '6001234500017',
      packagings: [{ name: 'Carton', quantity: 10, barcode: '6001234500024' }],
    };
    const made = await newItem(fields, itemId);
    expect(made).toMatchObject({
      id: itemId,
      kind: 'goods',
      serial: null,
      unitId: 'system:piece',
      price: '85000',
      cost: '60000',
      // A business under the actual earnings regime charges VAT.
      taxCode: 'TVA_STD',
      tracksStock: true,
      packagings: [
        {
          name: 'Carton',
          quantity: 10,
          barcode: '6001234500024',
          price: null,
        },
      ],
      parts: [],
      status: 'ACTIVE',
      version: 1,
    });
    expect(made.sku).toMatch(/^[A-Z0-9-]+$/);

    // The same command again, under another key: still one item.
    expect(await newItem(fields, itemId)).toEqual(made);
    expect(
      itemView.parse(
        await expectStatus(200, 'get', at(ROUTES.item, { itemId })),
      ),
    ).toEqual(made);
    const missing = await send(
      'get',
      at(ROUTES.item, { itemId: randomUUID() }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe(CATALOG_ERRORS.ITEM_NOT_FOUND);
  });

  it('refuses a price finer than the currency, a tax code the pack does not know, and a code taken', async () => {
    // The franc CFA has no decimals.
    const fine = await send('post', ROUTES.items, {
      itemId: randomUUID(),
      fields: { name: 'Bread', price: '150.50' },
    });
    expect(fine.status).toBe(422);
    expect(fine.body.code).toBe(CATALOG_ERRORS.FIELD_INVALID);
    const tax = await send('post', ROUTES.items, {
      itemId: randomUUID(),
      fields: { name: 'Bread', price: '150', taxCode: 'VAT_MOON' },
    });
    expect(tax.status).toBe(422);
    // A number where a decimal string belongs: the shape is wrong.
    const number = await send('post', ROUTES.items, {
      itemId: randomUUID(),
      fields: { name: 'Bread', price: 150 },
    });
    expect(number.status).toBe(400);

    await newItem({ name: 'Bread', price: '150', sku: 'BRD-1' });
    const taken = await send('post', ROUTES.items, {
      itemId: randomUUID(),
      fields: { name: 'Brioche', price: '300', sku: 'brd-1' },
    });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(CATALOG_ERRORS.SKU_TAKEN);
  });

  it('proposes the not-liable tax code to a business that does not charge VAT', async () => {
    const small = await person('Bo Example');
    const theirs = await startBusiness(small, 'igs');
    const item = await newItem({ name: 'Bread', price: '150' }, randomUUID(), {
      who: small,
      in: theirs,
    });
    expect(item.taxCode).toBe('TVA_OUT_OF_SCOPE');
  });

  it('keeps services out of stock and kits made of other items, which stay while a kit uses them', async () => {
    const service = await newItem({
      kind: 'service',
      name: 'Screen repair',
      price: '15000',
    });
    expect(service).toMatchObject({
      kind: 'service',
      unitId: 'system:service',
      tracksStock: false,
    });
    const packed = await send('post', ROUTES.items, {
      itemId: randomUUID(),
      fields: {
        kind: 'service',
        name: 'Delivery',
        price: '1000',
        packagings: [{ name: 'Carton', quantity: 2 }],
      },
    });
    expect(packed.status).toBe(422);

    const phone = await newItem({ name: 'Kora K3 phone', price: '85000' });
    const kit = await newItem({
      kind: 'kit',
      name: 'Phone with repair cover',
      price: '95000',
      parts: [
        { itemId: phone.id, quantity: '1' },
        { itemId: service.id, quantity: '1' },
      ],
    });
    expect(kit).toMatchObject({
      kind: 'kit',
      tracksStock: false,
      parts: [
        { itemId: phone.id, variantId: null, quantity: '1' },
        { itemId: service.id, variantId: null, quantity: '1' },
      ],
    });
    const used = await send('delete', at(ROUTES.item, { itemId: phone.id }));
    expect(used.status).toBe(409);
    expect(used.body.code).toBe(CATALOG_ERRORS.ITEM_IN_USE);
    await expectStatus(204, 'delete', at(ROUTES.item, { itemId: kit.id }));
    await expectStatus(204, 'delete', at(ROUTES.item, { itemId: phone.id }));
  });

  it('changes an item from the version seen, never its kind, and archives, restores and deletes it', async () => {
    const item = await newItem({ name: 'Bread', price: '150' });
    const route = at(ROUTES.item, { itemId: item.id });
    const updated = itemUpdated.parse(
      await expectStatus(200, 'patch', route, {
        version: 1,
        changes: { price: '175', description: 'Baked at dawn' },
      }),
    );
    expect(updated.item).toMatchObject({ price: '175', version: 2 });
    expect([...updated.changed].sort()).toEqual(['description', 'price']);

    const stale = await send('patch', route, {
      version: 1,
      changes: { price: '200' },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);
    // The kind is not even a field a change may name.
    expect(
      (await send('patch', route, { version: 2, changes: { kind: 'kit' } }))
        .status,
    ).toBe(400);

    await expectStatus(
      200,
      'post',
      at(ROUTES.itemArchive, { itemId: item.id }),
    );
    const names = async (query = '') =>
      itemPage
        .parse(await expectStatus(200, 'get', `${ROUTES.items}${query}`))
        .items.map(({ name }) => name);
    expect(await names()).toEqual([]);
    expect(await names('?status=ARCHIVED')).toEqual(['Bread']);
    const archived = await send('patch', route, {
      version: 3,
      changes: { price: '200' },
    });
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe(CATALOG_ERRORS.ITEM_ARCHIVED);
    await expectStatus(
      200,
      'post',
      at(ROUTES.itemRestore, { itemId: item.id }),
    );
    expect(await names()).toEqual(['Bread']);
    await expectStatus(204, 'delete', route);
    expect(await names('?status=ARCHIVED')).toEqual([]);
  });

  it('lists items by name a page at a time, and finds them by words, code or barcode', async () => {
    for (const name of ['Cassava flour', 'Avocado', 'Banana', 'Dates']) {
      await newItem({ name, price: '500' });
    }
    const first = itemPage.parse(
      await expectStatus(200, 'get', `${ROUTES.items}?limit=3`),
    );
    expect(first.items.map(({ name }) => name)).toEqual([
      'Avocado',
      'Banana',
      'Cassava flour',
    ]);
    expect(first.next).not.toBeNull();
    const second = itemPage.parse(
      await expectStatus(
        200,
        'get',
        `${ROUTES.items}?limit=3&after=${first.next ?? ''}`,
      ),
    );
    expect(second).toEqual({
      items: [expect.objectContaining({ name: 'Dates' })],
      next: null,
    });
    const found = itemPage.parse(
      await expectStatus(200, 'get', `${ROUTES.items}?search=flour`),
    );
    expect(found.items.map(({ name }) => name)).toEqual(['Cassava flour']);
    expect((await send('get', `${ROUTES.items}?limit=101`)).status).toBe(400);
  });

  it('looks up what a scanned or typed code names: an item, a packaging, or a variant', async () => {
    const phone = await newItem({
      name: 'Kora K3 phone',
      price: '85000',
      sku: 'TEL-K3',
      barcode: '6001234500031',
      packagings: [{ name: 'Carton', quantity: 10, barcode: '6001234500048' }],
    });
    const lookup = async (code: string) =>
      itemLookup.parse(
        await expectStatus(
          200,
          'get',
          `${ROUTES.itemLookup}?code=${encodeURIComponent(code)}`,
        ),
      );
    expect(await lookup('tel-k3')).toMatchObject({
      item: { id: phone.id },
      packaging: null,
      variant: null,
    });
    expect((await lookup('6001234500031')).item.id).toBe(phone.id);
    expect((await lookup('6001234500048')).packaging).toMatchObject({
      name: 'Carton',
      quantity: 10,
    });

    const variant = variantView.parse(
      await expectStatus(
        201,
        'post',
        at(ROUTES.itemVariants, { itemId: phone.id }),
        {
          variantId: randomUUID(),
          fields: { name: 'Blue', barcode: '6001234500055' },
        },
      ),
    );
    expect(variant.code).toBe('TEL-K3/1');
    expect((await lookup('TEL-K3/1')).variant?.id).toBe(variant.id);
    expect((await lookup('6001234500055')).variant?.id).toBe(variant.id);

    const none = await send('get', `${ROUTES.itemLookup}?code=NOTHING-9`);
    expect(none.status).toBe(404);
    expect(none.body.code).toBe(CATALOG_ERRORS.ITEM_NOT_FOUND);
    expect((await send('get', ROUTES.itemLookup)).status).toBe(400);
  });

  it('previews variants, makes every combination once, and keeps the values they use', async () => {
    const attribute = async (name: string, values: string[]) => {
      const made = attributeView.parse(
        await expectStatus(201, 'post', ROUTES.attributes, {
          attributeId: randomUUID(),
          fields: { name },
        }),
      );
      const ids: string[] = [];
      for (const value of values) {
        ids.push(
          valueView.parse(
            await expectStatus(
              201,
              'post',
              at(ROUTES.attributeValues, { attributeId: made.id }),
              { valueId: randomUUID(), fields: { value } },
            ),
          ).id,
        );
      }
      return { id: made.id, values: ids };
    };
    const colour = await attribute('Colour', ['Black', 'White']);
    const storage = await attribute('Storage', ['64 GB', '128 GB']);
    const phone = await newItem({
      name: 'Kora K3 phone',
      price: '85000',
      sku: 'TEL-K4',
    });
    const plan = {
      selections: [
        { attributeId: colour.id, valueIds: colour.values },
        { attributeId: storage.id, valueIds: storage.values },
      ],
      overrides: [
        {
          valueIds: [colour.values[1] ?? '', storage.values[1] ?? ''],
          price: '95000',
        },
      ],
    };
    const preview = variantPreview.parse(
      await expectStatus(
        200,
        'post',
        at(ROUTES.variantPreview, { itemId: phone.id }),
        plan,
        { key: null },
      ),
    );
    expect(
      preview.variants.map(({ name, price, exists }) => [name, price, exists]),
    ).toEqual([
      ['Black 64 GB', null, false],
      ['Black 128 GB', null, false],
      ['White 64 GB', null, false],
      ['White 128 GB', '95000', false],
    ]);
    // A preview makes nothing.
    expect(
      variantList.parse(
        await expectStatus(
          200,
          'get',
          at(ROUTES.itemVariants, { itemId: phone.id }),
        ),
      ).variants,
    ).toEqual([]);

    const made = variantList.parse(
      await expectStatus(
        200,
        'post',
        at(ROUTES.variantGenerate, { itemId: phone.id }),
        plan,
      ),
    ).variants;
    expect(made.map(({ code }) => code)).toEqual([
      'TEL-K4/1',
      'TEL-K4/2',
      'TEL-K4/3',
      'TEL-K4/4',
    ]);
    // Asked again, nothing more is made.
    expect(
      variantList.parse(
        await expectStatus(
          200,
          'post',
          at(ROUTES.variantGenerate, { itemId: phone.id }),
          plan,
        ),
      ).variants,
    ).toEqual([]);
    expect(
      variantPreview
        .parse(
          await expectStatus(
            200,
            'post',
            at(ROUTES.variantPreview, { itemId: phone.id }),
            plan,
          ),
        )
        .variants.every(({ exists }) => exists),
    ).toBe(true);

    const first = made[0] as (typeof made)[number];
    const priced = variantView.parse(
      await expectStatus(
        200,
        'patch',
        at(ROUTES.variant, { variantId: first.id }),
        { version: 1, changes: { price: '80000' } },
      ),
    );
    expect(priced).toMatchObject({ price: '80000', version: 2 });

    // A value a variant uses stays.
    const used = await send(
      'delete',
      at(ROUTES.value, { valueId: colour.values[0] ?? '' }),
    );
    expect(used.status).toBe(409);
    expect(used.body.code).toBe(CATALOG_ERRORS.VALUE_IN_USE);

    await expectStatus(
      200,
      'post',
      at(ROUTES.variantArchive, { variantId: first.id }),
    );
    expect(
      variantList
        .parse(
          await expectStatus(
            200,
            'get',
            at(ROUTES.itemVariants, { itemId: phone.id }),
          ),
        )
        .variants.map(({ code }) => code),
    ).toEqual(['TEL-K4/2', 'TEL-K4/3', 'TEL-K4/4']);
    await expectStatus(
      200,
      'post',
      at(ROUTES.variantRestore, { variantId: first.id }),
    );
    await expectStatus(
      204,
      'delete',
      at(ROUTES.variant, { variantId: first.id }),
    );
  });

  it('lets whoever sees the catalog read items, and only those who keep them change them', async () => {
    const item = await newItem({ name: 'Bread', price: '150' });
    const cashier = await member('cashier');
    await expectStatus(
      200,
      'get',
      at(ROUTES.item, { itemId: item.id }),
      undefined,
      {
        who: cashier,
        permissions: ['catalog:view'],
      },
    );
    expect(
      (
        await send(
          'post',
          ROUTES.items,
          { itemId: randomUUID(), fields: { name: 'Cake', price: '900' } },
          { who: cashier, permissions: ['catalog:view'] },
        )
      ).status,
    ).toBe(403);
    // Even with a token that says otherwise, the role decides.
    const forged = await send(
      'patch',
      at(ROUTES.item, { itemId: item.id }),
      { version: 1, changes: { price: '1' } },
      { who: cashier, permissions: ALL },
    );
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe(CATALOG_ERRORS.ACCESS_DENIED);

    const storekeeper = await member('storekeeper');
    await newItem({ name: 'Cake', price: '900' }, randomUUID(), {
      who: storekeeper,
    });
    await expectStatus(
      204,
      'delete',
      at(ROUTES.item, { itemId: item.id }),
      undefined,
      { who: storekeeper },
    );
  });

  it("never shows or changes another business's items", async () => {
    const item = await newItem({
      name: 'Bread',
      price: '150',
      sku: 'BRD-9',
    });
    const stranger = await person('Bo Example');
    const theirs = await startBusiness(stranger);
    const asStranger = { who: stranger, in: theirs };
    expect(
      itemPage.parse(
        await expectStatus(200, 'get', ROUTES.items, undefined, asStranger),
      ).items,
    ).toEqual([]);
    expect(
      (
        await send(
          'get',
          at(ROUTES.item, { itemId: item.id }),
          undefined,
          asStranger,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await send(
          'get',
          `${ROUTES.itemLookup}?code=BRD-9`,
          undefined,
          asStranger,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await send(
          'delete',
          at(ROUTES.item, { itemId: item.id }),
          undefined,
          asStranger,
        )
      ).status,
    ).toBe(404);
  });
});
