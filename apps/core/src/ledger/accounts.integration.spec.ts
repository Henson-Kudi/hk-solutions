import { randomUUID } from 'node:crypto';
import {
  CORE_ACCOUNT_ROUTES,
  CORE_AUTH_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  accountAdded,
  accountList,
  accountView,
  chartImportPreview,
  missingRolesView,
  roleAssigned,
  signedUp,
  type AccountView,
} from '@hk/contracts/core-api';
import { coreJournalPosted } from '@hk/contracts/events';
import { ACCOUNT_ERRORS } from '@hk/core/accounts/domain';
import { giveFakePasskey } from '@hk/core/identity/application';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The chart of accounts over HTTP (ADR 0104), as the gateway forwards each
 * request. Core's real services on a real PostgreSQL. Needs
 * HK_TEST_DATABASE_URL.
 *
 * Every name, number and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_ACCOUNT_ROUTES;
const ALL = [
  'accounts:view',
  'accounts:create',
  'accounts:update',
  'accounts:archive',
];

const at = (route: string, id: string): string =>
  route.replace(/:(accountId|role)/, id);
const named = (en: string, fr = en) => ({ en, fr });

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the chart of accounts', () => {
  let server: TestServer;
  let owner: string;
  let scope: { tenantId: string; businessId: string };
  let mainBranch: string;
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

  const person = async (name: string): Promise<string> => {
    people += 1;
    const phone = `+2376000057${String(people).padStart(2, '0')}`;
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
    return userId;
  };

  const send = async (
    who: string,
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    route: string,
    body?: object,
    options: { permissions?: string[]; key?: string } = {},
  ) => {
    const call = http()
      [method](route)
      .set(
        'Authorization',
        `Bearer ${await server.gateway.userToken({
          audience: 'core',
          userId: who,
          ...scope,
          sessionId: randomUUID(),
          permissions: options.permissions ?? ALL,
        })}`,
      );
    if (method !== 'get') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    return body === undefined ? call : call.send(body);
  };

  const chart = async (query = '', who = owner): Promise<AccountView[]> => {
    const answer = await send(who, 'get', `${ROUTES.accounts}${query}`);
    expect(answer.status).toBe(200);
    return accountList.parse(answer.body).accounts;
  };
  const byCode = async (code: string): Promise<AccountView> => {
    const found = (await chart('?includeArchived=true')).find(
      (account) => account.code === code,
    );
    if (!found) throw new Error('no such account');
    return found;
  };
  const add = async (body: object, query = '', who = owner) => {
    const answer = await send(who, 'post', `${ROUTES.accounts}${query}`, body);
    expect(answer.status).toBe(201);
    return accountAdded.parse(answer.body);
  };
  const acting = () => ({
    scope,
    actor: { userId: owner, isOwner: true, permissions: [] },
  });
  /** Puts money on an account: the owner brings cash into the shop. */
  const bringIn = async (accountId: string, amount: string) => {
    const capital = await byCode('101');
    const line = (id: string, debit: string, credit: string) => ({
      accountId: id,
      branchId: mainBranch,
      debit,
      credit,
      // Signed: what is credited is below zero.
      amountTxn: credit === '0' ? debit : `-${credit}`,
    });
    await server.parts.core.ledger.postManualJournal({
      ...acting(),
      requestId: randomUUID(),
      journal: {
        journalType: 'GENERAL',
        postingDate: today(),
        currency: 'XAF',
        exchangeRate: '1',
        lines: [line(accountId, amount, '0'), line(capital.id, '0', amount)],
      },
    });
  };
  const today = (): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(
      new Date(),
    );
  const balanceOf = async (accountId: string): Promise<number> => {
    const balances = await server.parts.core.ledger.listBalances(acting());
    return balances
      .filter((balance) => balance.accountId === accountId)
      .reduce(
        (sum, { debit, credit }) => sum + Number(debit) - Number(credit),
        0,
      );
  };
  const member = async (key: string, branchIds: string[] | null = null) => {
    const { access } = server.parts.core;
    const asOwner = { scope, actorUserId: owner };
    const userId = await person('Cy Example');
    const roles = await access.listRoles(asOwner);
    await access.addMember({
      ...asOwner,
      userId,
      roleId: roles.find((role) => role.key === key)?.id ?? '',
      branchIds,
    });
    return userId;
  };

  beforeAll(async () => {
    server = await startTestServer(adminUrl as string);
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  /** A business of the owner, with its books, open to its team. */
  const open = async (
    from: { from: 'template' } | { from: 'import'; csv: string },
  ): Promise<void> => {
    const { businesses, locations, onboarding } = server.parts.core;
    const { business } = await onboarding.startBusiness({
      userId: owner,
      country: 'CM',
      name: 'Ada Boutique',
      legalForm: 'sarl',
      registration: { niu: 'M012345678901A', tax_regime: 'real' },
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
    await onboarding.setUpBooks({ ...acting(), chart: from });
    await businesses.completeSetupStep({ ...acting(), step: 'products' });
    const [main] = await locations.listBranches(acting());
    mainBranch = main?.id ?? '';
  };

  beforeEach(async () => {
    owner = await person('Ada Example');
    await open({ from: 'template' });
  }, 60_000);

  it('shows the chart by code, with what each account is for', async () => {
    const accounts = await chart();
    const codes = accounts.map(({ code }) => code);
    expect(codes).toEqual([...codes].sort());
    expect(accounts.find(({ code }) => code === '411')).toMatchObject({
      name: { en: 'Trade receivables', fr: 'Clients' },
      type: 'ASSET',
      systemRole: 'ar.trade',
      isPostable: true,
      status: 'ACTIVE',
    });
  });

  it('adds an account beneath another, once for one key', async () => {
    const bank = await byCode('52');
    const key = randomUUID();
    const body = {
      code: '522',
      name: named('Second bank', 'Deuxième banque'),
      parentId: bank.id,
      currency: 'XAF',
    };
    const first = await send(owner, 'post', ROUTES.accounts, body, { key });
    expect(first.status).toBe(201);
    const { account, takeover } = accountAdded.parse(first.body);
    expect(account).toMatchObject({
      code: '522',
      type: 'ASSET',
      subtype: 'BANK',
      currency: 'XAF',
      parentId: bank.id,
    });
    expect(takeover).toBeNull();
    const again = await send(owner, 'post', ROUTES.accounts, body, { key });
    expect(again.body).toEqual(first.body);

    const taken = await send(owner, 'post', ROUTES.accounts, body);
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(ACCOUNT_ERRORS.CODE_TAKEN);
  });

  it('moves the balance and the role to the first account beneath one in use', async () => {
    const till = await byCode('571');
    await bringIn(till.id, '250000');
    const body = { code: '5711', name: named('Till 1'), parentId: till.id };
    const refused = await send(owner, 'post', ROUTES.accounts, body);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe(ACCOUNT_ERRORS.PARENT_NEEDS_HEIR);
    expect(await balanceOf(till.id)).toBe(250000);

    const { account, takeover } = await add({ ...body, takesOverParent: true });
    expect(takeover).toEqual({
      fromAccountId: till.id,
      role: 'cash.main',
      balanceMoved: true,
    });
    expect(await balanceOf(till.id)).toBe(0);
    expect(await balanceOf(account.id)).toBe(250000);
    expect(await byCode('571')).toMatchObject({
      isPostable: false,
      systemRole: null,
    });
  });

  it('changes an account from the version that was read, and no other', async () => {
    const rent = await byCode('622');
    const route = at(ROUTES.account, rent.id);
    const name = named('Shop rent', 'Loyer de la boutique');
    const changed = await send(owner, 'patch', route, {
      name,
      version: rent.version,
    });
    expect(changed.status).toBe(200);
    expect(accountView.parse(changed.body)).toMatchObject({
      name,
      version: rent.version + 1,
    });

    const stale = await send(owner, 'patch', route, {
      name: named('Other'),
      version: rent.version,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(ACCOUNT_ERRORS.CHANGED_MEANWHILE);
    expect((await byCode('622')).name).toEqual(name);
  });

  it('moves a role in a chart the business brought, and never one the country fixed', async () => {
    const fixed = await send(owner, 'put', at(ROUTES.role, 'bank.main'), {
      accountId: (await byCode('622')).id,
    });
    expect(fixed.status).toBe(409);
    expect(fixed.body.code).toBe(ACCOUNT_ERRORS.ROLE_LOCKED);

    // The same accounts, as another business would bring them in a file.
    const template = await chart();
    const codeOf = new Map(template.map(({ id, code }) => [id, code]));
    const csv = [
      'code;name;type;parent;role',
      ...template.map((one) =>
        [
          one.code,
          `Account ${one.code}`,
          one.type,
          one.parentId ? codeOf.get(one.parentId) : '',
          one.systemRole ?? '',
        ].join(';'),
      ),
    ].join('\n');
    await open({ from: 'import', csv });

    const { account } = await add({
      code: '522',
      name: named('Second bank'),
      parentId: (await byCode('52')).id,
    });
    const route = at(ROUTES.role, 'bank.main');
    const moved = await send(owner, 'put', route, { accountId: account.id });
    expect(moved.status).toBe(200);
    expect(roleAssigned.parse(moved.body)).toMatchObject({
      previous: { code: '521', systemRole: null },
      holder: { code: '522', systemRole: 'bank.main' },
    });
    const unknown = await send(owner, 'put', at(ROUTES.role, 'no.such'), {
      accountId: account.id,
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe(ACCOUNT_ERRORS.ROLE_UNKNOWN);
  });

  it('archives, restores and deletes only what the books allow', async () => {
    const parentId = (await byCode('52')).id;
    const used = (await add({ code: '522', name: named('Used'), parentId }))
      .account;
    const unused = (await add({ code: '523', name: named('Unused'), parentId }))
      .account;
    await bringIn(used.id, '1000');

    const withBalance = await send(owner, 'post', at(ROUTES.archive, used.id));
    expect(withBalance.status).toBe(409);
    expect(withBalance.body.code).toBe(ACCOUNT_ERRORS.BALANCE_NOT_ZERO);
    const withPostings = await send(
      owner,
      'delete',
      at(ROUTES.account, used.id),
    );
    expect(withPostings.status).toBe(409);
    expect(withPostings.body.code).toBe(ACCOUNT_ERRORS.HAS_POSTINGS);

    const archived = await send(owner, 'post', at(ROUTES.archive, unused.id));
    expect(archived.status).toBe(200);
    expect(archived.body.status).toBe('ARCHIVED');
    expect((await chart()).map(({ id }) => id)).not.toContain(unused.id);
    const restored = await send(owner, 'post', at(ROUTES.restore, unused.id));
    expect(restored.body.status).toBe('ACTIVE');
    const gone = await send(owner, 'delete', at(ROUTES.account, unused.id));
    expect(gone.status).toBe(204);
    expect(
      (await send(owner, 'delete', at(ROUTES.account, unused.id))).status,
    ).toBe(404);
  });

  it('keeps someone limited to a branch to what is that branch’s', async () => {
    const manager = await member('manager', [mainBranch]);
    const query = `?branchId=${mainBranch}`;
    expect((await send(manager, 'get', ROUTES.accounts)).status).toBe(403);
    const seen = (await chart(query, manager)).map(({ code }) => code);
    expect(seen).toContain('571');
    expect(seen).not.toContain('101');

    const parentId = (await byCode('57')).id;
    const till = { code: '572', name: named('Till'), parentId };
    const unnamed = await send(manager, 'post', ROUTES.accounts, till);
    expect(unnamed.status).toBe(403);
    expect(unnamed.body.code).toBe(ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED);
    const { account } = await add(till, query, manager);
    expect(account.ownerBranchId).toBe(mainBranch);

    const rent = await byCode('622');
    const others = await send(
      manager,
      'patch',
      `${at(ROUTES.account, rent.id)}${query}`,
      { name: named('Mine'), version: rent.version },
    );
    expect(others.status).toBe(403);
    const role = await send(manager, 'put', at(ROUTES.role, 'cash.main'), {
      accountId: account.id,
    });
    expect(role.status).toBe(403);
  });

  it('is refused without the permission, from the token and from the role', async () => {
    const viewer = await member('viewer');
    expect((await chart('', viewer)).length).toBeGreaterThan(0);
    const { id, version } = await byCode('622');
    const csv = 'code,name,type';
    const requests: [
      'post' | 'patch' | 'put' | 'delete',
      string,
      object | undefined,
    ][] = [
      [
        'post',
        ROUTES.accounts,
        { code: '900', name: named('X'), type: 'ASSET' },
      ],
      ['patch', at(ROUTES.account, id), { name: named('X'), version }],
      ['delete', at(ROUTES.account, id), undefined],
      ['post', at(ROUTES.archive, id), undefined],
      ['post', at(ROUTES.restore, id), undefined],
      ['put', at(ROUTES.role, 'bank.main'), { accountId: id }],
      ['post', ROUTES.importPreview, { csv: `${csv}\n1,X,ASSET` }],
    ];
    for (const [method, route, body] of requests) {
      expect((await send(viewer, method, route, body)).status).toBe(403);
      const permissions = ['accounts:view'];
      const asOwner = await send(owner, method, route, body, { permissions });
      expect(asOwner.status).toBe(403);
    }
    const none = { permissions: [] };
    expect(
      (await send(owner, 'get', ROUTES.accounts, undefined, none)).status,
    ).toBe(403);
  });

  it('says what a file still needs, and stores nothing', async () => {
    const before = await chart('?includeArchived=true');
    const answer = await send(owner, 'post', ROUTES.importPreview, {
      csv: 'code;name;type\n411;Clients;ASSET\n521;Banque;ASSET',
      roleMapping: { 'ar.trade': '411' },
    });
    expect(answer.status).toBe(200);
    const preview = chartImportPreview.parse(answer.body);
    expect(preview.accounts).toBe(2);
    expect(preview.rows.map((row) => [row.code, row.name.fr])).toEqual([
      ['411', 'Clients'],
      ['521', 'Banque'],
    ]);
    expect(preview.unmappedRoles).not.toContain('ar.trade');
    expect(await chart('?includeArchived=true')).toEqual(before);

    const unreadable = await send(owner, 'post', ROUTES.importPreview, {
      csv: 'colour,size\nred,12',
    });
    expect(unreadable.status).toBe(422);
    expect(unreadable.body.code).toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
  });

  it('says which roles products would lack, and none on the country’s chart (ADR 0145)', async () => {
    const asked = `${ROUTES.missingRoles}?products=sales,purchases,inventory`;
    const viewer = await member('viewer');
    const answer = await send(viewer, 'get', asked);
    expect(answer.status).toBe(200);
    expect(missingRolesView.parse(answer.body)).toEqual({ roles: [] });

    const unknown = await send(
      owner,
      'get',
      `${ROUTES.missingRoles}?products=cars`,
    );
    expect(unknown.status).toBe(400);
    const none = { permissions: [] };
    expect((await send(owner, 'get', asked, undefined, none)).status).toBe(403);
  });

  it('writes each change in the trail of the business, with codes and no name', async () => {
    const { account } = await add({
      code: '522',
      name: named('Secret bank'),
      parentId: (await byCode('52')).id,
    });
    await send(owner, 'delete', at(ROUTES.account, account.id));
    const { rows } = await server.schema.admin.query(
      `select actor_id, action, entity_type, entity_id, details
         from ${server.schema.name}.audit_events
        where business_id = $1
          and entity_type in ('core.chart', 'core.account')
        order by sequence`,
      [scope.businessId],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        actor_id: owner,
        action: 'create',
        entity_type: 'core.chart',
        entity_id: scope.businessId,
      }),
      expect.objectContaining({
        actor_id: owner,
        action: 'create',
        entity_id: account.id,
        details: expect.objectContaining({ code: '522' }),
      }),
      expect.objectContaining({
        actor_id: owner,
        action: 'delete',
        entity_id: account.id,
        details: { code: '522' },
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain('Secret');
  });

  /** The journals announced on core's outbox for the business (ADR 0113). */
  const announcedJournals = async (): Promise<string[]> => {
    const { rows } = await server.schema.admin.query(
      `select payload from ${server.schema.name}.outbox
        where business_id = $1 and topic = $2
        order by occurred_at, id`,
      [scope.businessId, coreJournalPosted.topic],
    );
    return rows.map((row) => String(row.payload.journalId));
  };

  // ⚑ ADR 0113: written before the code, merged marked it.failing.
  it('announces the journal that moves a balance to the account beneath', async () => {
    const till = await byCode('571');
    await bringIn(till.id, '250000');
    expect(await announcedJournals()).toHaveLength(1);
    await add({
      code: '5711',
      name: named('Till 1'),
      parentId: till.id,
      takesOverParent: true,
    });
    const announced = await announcedJournals();
    expect(announced).toHaveLength(2);
    expect(new Set(announced).size).toBe(2);
  });
});
