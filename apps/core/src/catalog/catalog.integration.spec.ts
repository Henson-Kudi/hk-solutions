import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_CATALOG_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  attributeLinkView,
  attributeList,
  attributeView,
  brandList,
  brandView,
  businessUnitView,
  categoryList,
  categoryView,
  modelView,
  reorderedAttributes,
  reorderedValues,
  seedAttributesResult,
  signedUp,
  unitList,
  valueView,
} from '@hk/contracts/core-api';
import { CATALOG_ERRORS } from '@hk/core/catalog/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The catalog's groundwork over HTTP (ADR 0109), as the gateway forwards
 * each request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Copper64-meadow'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_CATALOG_ROUTES;
const ALL = ['catalog:view', 'catalog:configure'];

const at = (route: string, values: Record<string, string>): string =>
  route.replace(/:([a-zA-Z]+)/g, (_all, name: string) => values[name] ?? '');

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the catalog groundwork', () => {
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
    const phone = `+2376000061${String(people).padStart(2, '0')}`;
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

  const startBusiness = async (who: { userId: string }) => {
    const { businesses, onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: who.userId,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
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

  const newCategory = async (name: string, parentId: string | null = null) =>
    categoryView.parse(
      await expectStatus(201, 'post', ROUTES.categories, {
        categoryId: randomUUID(),
        fields: { name, parentId },
      }),
    );

  const newAttribute = async (name: string, display?: string) =>
    attributeView.parse(
      await expectStatus(201, 'post', ROUTES.attributes, {
        attributeId: randomUUID(),
        fields: { name, ...(display ? { display } : {}) },
      }),
    );

  const newValue = async (attributeId: string, value: string) =>
    valueView.parse(
      await expectStatus(
        201,
        'post',
        at(ROUTES.attributeValues, { attributeId }),
        { valueId: randomUUID(), fields: { value } },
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

  it('keeps units: the system ones first, then the business own, made once for their id', async () => {
    const unitId = randomUUID();
    const fields = { name: 'Bale', abbreviation: 'bl', kind: 'QUANTITY' };
    const made = businessUnitView.parse(
      await expectStatus(201, 'post', ROUTES.units, { unitId, fields }),
    );
    expect(made).toEqual({
      id: unitId,
      name: 'Bale',
      abbreviation: 'bl',
      kind: 'QUANTITY',
      fractional: false,
      status: 'ACTIVE',
      version: 1,
    });
    // The same command again, under another key: still one unit.
    expect(
      await expectStatus(201, 'post', ROUTES.units, { unitId, fields }),
    ).toEqual(made);
    const other = await send('post', ROUTES.units, {
      unitId,
      fields: { name: 'Sack', kind: 'QUANTITY' },
    });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe(CATALOG_ERRORS.ID_TAKEN);
    const twin = await send('post', ROUTES.units, {
      unitId: randomUUID(),
      fields: { name: 'bale', kind: 'QUANTITY' },
    });
    expect(twin.status).toBe(409);
    expect(twin.body.code).toBe(CATALOG_ERRORS.UNIT_NAME_TAKEN);

    const { units } = unitList.parse(
      await expectStatus(200, 'get', ROUTES.units),
    );
    const own = units.filter((unit) => !unit.system);
    expect(own).toEqual([{ ...made, system: false }]);
    expect(units[0]?.system).toBe(true);
    expect(units.findIndex((unit) => !unit.system)).toBe(
      units.length - own.length,
    );
  });

  it('changes a unit only from the version the person saw, archives, restores and deletes it', async () => {
    const unitId = randomUUID();
    await expectStatus(201, 'post', ROUTES.units, {
      unitId,
      fields: { name: 'Bale', kind: 'QUANTITY' },
    });
    const route = at(ROUTES.unit, { unitId });
    const changed = businessUnitView.parse(
      await expectStatus(200, 'patch', route, {
        version: 1,
        changes: { name: 'Big bale' },
      }),
    );
    expect(changed).toMatchObject({ name: 'Big bale', version: 2 });
    const stale = await send('patch', route, {
      version: 1,
      changes: { abbreviation: 'bb' },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(CATALOG_ERRORS.CHANGED_MEANWHILE);

    await expectStatus(200, 'post', at(ROUTES.unitArchive, { unitId }));
    const listed = async (includeArchived: boolean) =>
      unitList
        .parse(
          await expectStatus(
            200,
            'get',
            `${ROUTES.units}?includeArchived=${includeArchived}`,
          ),
        )
        .units.filter((unit) => !unit.system)
        .map(({ id, status }) => ({ id, status }));
    expect(await listed(false)).toEqual([]);
    expect(await listed(true)).toEqual([{ id: unitId, status: 'ARCHIVED' }]);
    await expectStatus(200, 'post', at(ROUTES.unitRestore, { unitId }));
    expect(await listed(false)).toEqual([{ id: unitId, status: 'ACTIVE' }]);

    await expectStatus(204, 'delete', route);
    expect(await listed(true)).toEqual([]);
    expect(
      (await send('patch', route, { version: 4, changes: { name: 'X' } }))
        .status,
    ).toBe(404);
  });

  it('refuses a system unit, a malformed request, or one without its idempotency key', async () => {
    expect(
      (
        await send('patch', '/catalog/units/system:piece', {
          version: 1,
          changes: { name: 'Thing' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send('post', ROUTES.units, {
          unitId: randomUUID(),
          fields: { name: 'Bale', kind: 'MOOD' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(
          'post',
          ROUTES.units,
          { unitId: randomUUID(), fields: { name: 'Bale', kind: 'QUANTITY' } },
          { key: null },
        )
      ).status,
    ).toBe(400);
  });

  it('keeps categories as a tree it never lets loop, deleting only what has nothing under it', async () => {
    const phones = await newCategory('Phones');
    const smart = await newCategory('Smartphones', phones.id);
    expect(smart.parentId).toBe(phones.id);

    const loop = await send(
      'post',
      at(ROUTES.categoryMove, { categoryId: phones.id }),
      {
        version: phones.version,
        parentId: smart.id,
      },
    );
    // A rule broken, not a conflict: 422.
    expect(loop.status).toBe(422);
    expect(loop.body.code).toBe(CATALOG_ERRORS.CATEGORY_CYCLE);

    const parentDelete = await send(
      'delete',
      at(ROUTES.category, { categoryId: phones.id }),
    );
    expect(parentDelete.status).toBe(409);
    expect(parentDelete.body.code).toBe(CATALOG_ERRORS.CATEGORY_HAS_CHILDREN);

    const moved = categoryView.parse(
      await expectStatus(
        200,
        'post',
        at(ROUTES.categoryMove, { categoryId: smart.id }),
        { version: smart.version, parentId: null },
      ),
    );
    expect(moved).toMatchObject({ parentId: null, version: 2 });
    const renamed = categoryView.parse(
      await expectStatus(
        200,
        'patch',
        at(ROUTES.category, { categoryId: phones.id }),
        { version: 1, changes: { description: 'Handsets' } },
      ),
    );
    expect(renamed.description).toBe('Handsets');

    const { categories } = categoryList.parse(
      await expectStatus(200, 'get', ROUTES.categories),
    );
    expect(categories.map(({ name }) => name)).toEqual([
      'Phones',
      'Smartphones',
    ]);

    await expectStatus(
      204,
      'delete',
      at(ROUTES.category, { categoryId: phones.id }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.categoryArchive, { categoryId: smart.id }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.categoryRestore, { categoryId: smart.id }),
    );
    const missing = await send(
      'patch',
      at(ROUTES.category, { categoryId: randomUUID() }),
      { version: 1, changes: { name: 'X' } },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe(CATALOG_ERRORS.CATEGORY_NOT_FOUND);
  });

  it('keeps brands with their models, hiding the models with an archived brand', async () => {
    const brandId = randomUUID();
    const brand = brandView.parse(
      await expectStatus(201, 'post', ROUTES.brands, {
        brandId,
        fields: { name: 'Kora' },
      }),
    );
    const model = modelView.parse(
      await expectStatus(201, 'post', at(ROUTES.brandModels, { brandId }), {
        modelId: randomUUID(),
        name: 'K3',
      }),
    );
    expect(model.brandId).toBe(brandId);
    const renamed = modelView.parse(
      await expectStatus(
        200,
        'patch',
        at(ROUTES.model, { modelId: model.id }),
        {
          version: 1,
          name: 'K3 Pro',
        },
      ),
    );
    expect(renamed).toMatchObject({ name: 'K3 Pro', version: 2 });
    await expectStatus(200, 'patch', at(ROUTES.brand, { brandId }), {
      version: brand.version,
      changes: { description: 'Phones' },
    });

    const brands = async (includeArchived = false) =>
      brandList.parse(
        await expectStatus(
          200,
          'get',
          `${ROUTES.brands}?includeArchived=${includeArchived}`,
        ),
      ).brands;
    expect(await brands()).toEqual([
      expect.objectContaining({
        id: brandId,
        description: 'Phones',
        models: [expect.objectContaining({ name: 'K3 Pro' })],
      }),
    ]);

    await expectStatus(200, 'post', at(ROUTES.brandArchive, { brandId }));
    expect(await brands()).toEqual([]);
    expect((await brands(true))[0]?.status).toBe('ARCHIVED');
    await expectStatus(200, 'post', at(ROUTES.brandRestore, { brandId }));

    await expectStatus(
      200,
      'post',
      at(ROUTES.modelArchive, { modelId: model.id }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.modelRestore, { modelId: model.id }),
    );
    await expectStatus(204, 'delete', at(ROUTES.model, { modelId: model.id }));
    await expectStatus(204, 'delete', at(ROUTES.brand, { brandId }));
    expect(await brands(true)).toEqual([]);
  });

  it('keeps attributes and their values in the order set, linked to categories', async () => {
    const colour = await newAttribute('Colour', 'SWATCHES');
    const size = await newAttribute('Size');
    expect(size).toMatchObject({ display: 'CHIPS', position: 1 });
    const black = await newValue(colour.id, 'Black');
    const white = await newValue(colour.id, 'White');
    const painted = valueView.parse(
      await expectStatus(
        200,
        'patch',
        at(ROUTES.value, { valueId: black.id }),
        {
          version: 1,
          changes: { colour: '#101010' },
        },
      ),
    );
    expect(painted.colour).toBe('#101010');

    const attributes = reorderedAttributes.parse(
      await expectStatus(200, 'put', ROUTES.attributeOrder, {
        order: [size.id, colour.id],
      }),
    ).attributes;
    expect(attributes.map(({ name, position }) => [name, position])).toEqual([
      ['Size', 0],
      ['Colour', 1],
    ]);
    const values = reorderedValues.parse(
      await expectStatus(
        200,
        'put',
        at(ROUTES.valueOrder, { attributeId: colour.id }),
        { order: [white.id, black.id] },
      ),
    ).values;
    expect(values.map(({ value }) => value)).toEqual(['White', 'Black']);
    const partial = await send('put', ROUTES.attributeOrder, {
      order: [size.id],
    });
    // Well formed, but not every attribute: 422.
    expect(partial.status).toBe(422);
    expect(partial.body.code).toBe(CATALOG_ERRORS.FIELD_INVALID);

    const phones = await newCategory('Phones');
    const link = attributeLinkView.parse(
      await expectStatus(
        200,
        'put',
        at(ROUTES.categoryAttribute, {
          categoryId: phones.id,
          attributeId: colour.id,
        }),
        { required: true },
      ),
    );
    expect(link).toEqual({
      categoryId: phones.id,
      attributeId: colour.id,
      required: true,
    });
    const listed = attributeList.parse(
      await expectStatus(200, 'get', ROUTES.attributes),
    ).attributes;
    expect(listed.map(({ name }) => name)).toEqual(['Size', 'Colour']);
    expect(listed[1]).toMatchObject({
      values: [
        expect.objectContaining({ value: 'White' }),
        expect.objectContaining({ value: 'Black', colour: '#101010' }),
      ],
      links: [link],
    });

    // Linked to a category, it stays; unlinked, it may go.
    const linked = await send(
      'delete',
      at(ROUTES.attribute, { attributeId: colour.id }),
    );
    expect(linked.status).toBe(409);
    expect(linked.body.code).toBe(CATALOG_ERRORS.ATTRIBUTE_IN_USE);
    await expectStatus(
      204,
      'delete',
      at(ROUTES.categoryAttribute, {
        categoryId: phones.id,
        attributeId: colour.id,
      }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.valueArchive, { valueId: white.id }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.valueRestore, { valueId: white.id }),
    );
    await expectStatus(204, 'delete', at(ROUTES.value, { valueId: white.id }));
    await expectStatus(
      200,
      'post',
      at(ROUTES.attributeArchive, { attributeId: size.id }),
    );
    await expectStatus(
      200,
      'post',
      at(ROUTES.attributeRestore, { attributeId: size.id }),
    );
    const restored = attributeList
      .parse(await expectStatus(200, 'get', ROUTES.attributes))
      .attributes.find(({ id }) => id === size.id);
    const shown = attributeView.parse(
      await expectStatus(
        200,
        'patch',
        at(ROUTES.attribute, { attributeId: size.id }),
        {
          version: restored?.version,
          changes: { display: 'DROPDOWN' },
        },
      ),
    );
    expect(shown.display).toBe('DROPDOWN');
    await expectStatus(
      204,
      'delete',
      at(ROUTES.attribute, { attributeId: colour.id }),
    );
  });

  it('seeds attributes that fit what the business sells, once', async () => {
    const first = seedAttributesResult.parse(
      await expectStatus(200, 'post', ROUTES.attributeSeed, {
        kind: 'clothing',
        language: 'fr',
      }),
    );
    expect(first.created).toBeGreaterThan(0);
    const listed = attributeList.parse(
      await expectStatus(200, 'get', ROUTES.attributes),
    ).attributes;
    expect(listed).toHaveLength(first.created);
    expect(listed.map(({ name }) => name)).toContain('Couleur');
    expect(
      seedAttributesResult.parse(
        await expectStatus(200, 'post', ROUTES.attributeSeed, {
          kind: 'clothing',
          language: 'fr',
        }),
      ),
    ).toEqual({ created: 0 });
  });

  it('lets whoever sees the catalog read it, and only whoever organises it change it', async () => {
    const category = await newCategory('Phones');
    const change = () => ({
      categoryId: randomUUID(),
      fields: { name: `Other ${randomUUID()}` },
    });

    // A cashier reads the catalog, and changes nothing.
    const cashier = await member('cashier');
    await expectStatus(200, 'get', ROUTES.categories, undefined, {
      who: cashier,
      permissions: ['catalog:view'],
    });
    expect(
      (
        await send('post', ROUTES.categories, change(), {
          who: cashier,
          permissions: ['catalog:view'],
        })
      ).status,
    ).toBe(403);
    // Even with a token that says otherwise, the role decides.
    const forged = await send('post', ROUTES.categories, change(), {
      who: cashier,
      permissions: ALL,
    });
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe(CATALOG_ERRORS.ACCESS_DENIED);

    // A storekeeper organises it.
    const storekeeper = await member('storekeeper');
    await expectStatus(201, 'post', ROUTES.categories, change(), {
      who: storekeeper,
    });
    await expectStatus(
      204,
      'delete',
      at(ROUTES.category, { categoryId: category.id }),
      undefined,
      { who: storekeeper },
    );

    // Without catalog:view, nothing is read.
    expect(
      (
        await send('get', ROUTES.units, undefined, {
          permissions: ['contacts:view'],
        })
      ).status,
    ).toBe(403);
  });

  it("never shows or changes another business's catalog", async () => {
    const category = await newCategory('Phones');
    const stranger = await person('Bo Example');
    const theirs = await startBusiness(stranger);
    const asStranger = { who: stranger, in: theirs };

    const seen = categoryList.parse(
      await expectStatus(200, 'get', ROUTES.categories, undefined, asStranger),
    );
    expect(seen.categories).toEqual([]);
    const touched = await send(
      'patch',
      at(ROUTES.category, { categoryId: category.id }),
      { version: 1, changes: { name: 'Mine now' } },
      asStranger,
    );
    expect(touched.status).toBe(404);
    const gone = await send(
      'delete',
      at(ROUTES.category, { categoryId: category.id }),
      undefined,
      asStranger,
    );
    expect(gone.status).toBe(404);
    expect(
      categoryList.parse(await expectStatus(200, 'get', ROUTES.categories))
        .categories,
    ).toEqual([category]);
  });

  it('records what people change in the catalog in the audit trail', async () => {
    const unitId = randomUUID();
    await expectStatus(201, 'post', ROUTES.units, {
      unitId,
      fields: { name: 'Bale', kind: 'QUANTITY' },
    });
    await expectStatus(200, 'patch', at(ROUTES.unit, { unitId }), {
      version: 1,
      changes: { name: 'Big bale' },
    });
    await expectStatus(204, 'delete', at(ROUTES.unit, { unitId }));
    const { rows } = await server.schema.admin.query(
      `select action, entity_type, actor_type, actor_id from ${server.schema.name}.audit_events
        where business_id = $1 and entity_id = $2 order by sequence`,
      [scope.businessId, unitId],
    );
    expect(rows.map(({ action }) => action)).toEqual([
      'create',
      'update',
      'delete',
    ]);
    expect(rows.every(({ entity_type }) => entity_type === 'core.unit')).toBe(
      true,
    );
    expect(rows[0]).toMatchObject({
      actor_type: 'user',
      actor_id: owner.userId,
    });
  });
});
