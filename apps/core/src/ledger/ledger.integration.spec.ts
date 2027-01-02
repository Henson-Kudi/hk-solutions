import { randomUUID } from 'node:crypto';
import {
  CORE_AUTH_ROUTES,
  CORE_LEDGER_ROUTES,
  CORE_REPORT_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  STEP_UP_REFUSALS,
  STEP_UP_TOKEN_HEADER,
  balanceSheetView,
  exceptionRetried,
  fiscalYearOpened,
  generalLedgerView,
  journalPage,
  journalView,
  openingBalancesPosted,
  openingBalancesView,
  startingMoneyPosted,
  startingMoneyView,
  periodList,
  postingExceptionList,
  profitAndLossView,
  revaluationDone,
  signedUp,
  trialBalanceView,
  type JournalView,
  type PeriodView,
} from '@hk/contracts/core-api';
import { coreJournalPosted } from '@hk/contracts/events';
import { STAFF_PERMISSIONS } from '@hk/core/entitlements/application';
import {
  giveFakePasskey,
  type FakePasskeyDevice,
} from '@hk/core/identity/application';
import { LEDGER_ERRORS } from '@hk/core/ledger/domain';
import { postgresTestUrl } from '@hk/platform/testing';
import request from 'supertest';
import { lastCodeOf, startStepUp, stepUpToken } from '../testing/step-up';
import { startTestServer, type TestServer } from '../testing/test-server';

/**
 * The books over HTTP (ADR 0105), as the gateway forwards each request.
 * Core's real services on a real PostgreSQL. Needs HK_TEST_DATABASE_URL.
 *
 * Every name, number, amount and password here is invented.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const PASSWORD = 'Harbour73-green'; // gitleaks:allow (made up for the tests)
const ROUTES = CORE_LEDGER_ROUTES;
const REPORTS = CORE_REPORT_ROUTES;
const REOPEN = 'core.periods.reopen';
const ALL = [
  'accounts:view',
  'accounts:opening_balances',
  'journals:view',
  'journals:create',
  'journals:reverse',
  'periods:view',
  'periods:soft_close',
  'periods:close',
  'periods:reopen',
  'reports:view',
];

interface Person {
  userId: string;
  sessionId: string;
  device: FakePasskeyDevice;
}

const at = (route: string, id: string): string =>
  route.replace(/:(journalId|periodId|exceptionId)/, id);

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('the books', () => {
  let server: TestServer;
  let owner: Person;
  let scope: { tenantId: string; businessId: string };
  let main: string;
  let ids: Map<string, string>;
  let periods: PeriodView[];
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

  const person = async (name: string): Promise<Person> => {
    people += 1;
    const phone = `+2376000058${String(people).padStart(2, '0')}`;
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
    return {
      userId,
      sessionId: randomUUID(),
      device: await giveFakePasskey(server.parts.core.passkeys, userId),
    };
  };
  const personAuth = async (who: Person): Promise<string> =>
    `Bearer ${await server.gateway.personToken({
      audience: 'core',
      userId: who.userId,
      sessionId: who.sessionId,
      signedInAt: new Date().toISOString(),
      setupOnly: false,
    })}`;

  const send = async (
    method: 'get' | 'post' | 'put',
    route: string,
    body?: object,
    options: {
      who?: Person;
      key?: string;
      stepUp?: string;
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
    if (method !== 'get') {
      call.set('Idempotency-Key', options.key ?? randomUUID());
    }
    if (options.stepUp) call.set(STEP_UP_TOKEN_HEADER, options.stepUp);
    return body === undefined ? call : call.send(body);
  };

  const acting = () => ({
    scope,
    actor: { userId: owner.userId, isOwner: true, permissions: [] },
  });
  const account = (code: string): string => {
    const found = ids.get(code);
    if (!found) throw new Error('no such account');
    return found;
  };
  const line = (
    code: string,
    debit: string,
    credit: string,
    amountTxn = credit === '0' ? debit : `-${credit}`,
    branchId = main,
  ) => ({ accountId: account(code), branchId, debit, credit, amountTxn });
  /** The owner brings money into the shop, on the first day of a period. */
  const capital = (amount: string, period = 0) => ({
    journalType: 'GENERAL',
    postingDate: periods[period]?.startDate ?? '',
    currency: 'XAF',
    exchangeRate: '1',
    lines: [line('571', amount, '0'), line('101', '0', amount)],
  });
  const post = async (
    body: object,
    options?: Parameters<typeof send>[3],
  ): Promise<JournalView> => {
    const answer = await send('post', ROUTES.journals, body, options);
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return journalView.parse(answer.body);
  };
  const journals = async (): Promise<number> => {
    const { rows } = await server.schema.admin.query(
      `select count(*)::int as n from ${server.schema.name}.journals
        where business_id = $1`,
      [scope.businessId],
    );
    return rows[0].n;
  };
  const listPeriods = async (): Promise<PeriodView[]> =>
    periodList.parse((await send('get', ROUTES.periods)).body).periods;
  const periodId = (index: number): string => periods[index]?.id ?? '';
  const change = (route: string, index: number, options = {}) =>
    send('post', at(route, periodId(index)), undefined, options);
  const reopen = async (index: number, to: 'OPEN' | 'SOFT_CLOSED') => {
    const key = randomUUID();
    const body = { to };
    const stepUp = await stepUpToken(server, await personAuth(owner), {
      action: REOPEN,
      businessId: scope.businessId,
      params: { periodId: periodId(index) },
      body,
      idempotencyKey: key,
      device: owner.device,
    });
    return send('post', at(ROUTES.reopen, periodId(index)), body, {
      key,
      stepUp,
    });
  };
  const member = async (key: string, branchIds: string[] | null = null) => {
    const { access } = server.parts.core;
    const asOwner = { scope, actorUserId: owner.userId };
    const who = await person('Cy Example');
    const roles = await access.listRoles(asOwner);
    await access.addMember({
      ...asOwner,
      userId: who.userId,
      roleId: roles.find((role) => role.key === key)?.id ?? '',
      branchIds,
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
    const { businesses, chart, entitlements, locations, onboarding } =
      server.parts.core;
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
    await entitlements.grant({
      staff: {
        staffId: randomUUID(),
        permissions: [STAFF_PERMISSIONS.grant],
      },
      scope,
      product: 'accounting',
      included: {},
      reason: 'For the tests',
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    main = (await locations.listBranches(acting()))[0]?.id ?? '';
    ids = new Map(
      (await chart.listAccounts(acting())).map(({ code, id }) => [code, id]),
    );
    periods = await listPeriods();
  }, 60_000);

  it('posts a journal entered by hand, once for one key, and shows it', async () => {
    const key = randomUUID();
    const body = capital('250000');
    const journal = await post(body, { key });
    expect(journal).toMatchObject({
      journalType: 'GENERAL',
      status: 'POSTED',
      periodId: periodId(0),
      reversalOf: null,
      lines: [{ debit: '250000' }, { credit: '250000' }],
    });
    expect(await post(body, { key })).toEqual(journal);
    expect(await journals()).toBe(1);
    const read = await send('get', at(ROUTES.journal, journal.id));
    expect(journalView.parse(read.body)).toEqual(journal);
    expect((await send('get', at(ROUTES.journal, randomUUID()))).status).toBe(
      404,
    );
  });

  it('refuses a key that someone else used for another journal', async () => {
    const who = await member('accountant');
    const key = randomUUID();
    await post(capital('1000'), { key });
    const other = await send('post', ROUTES.journals, capital('2000'), {
      key,
      who,
    });
    expect(other.status).toBe(422);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await post(capital('2000'), { who })).lines[0]?.debit).toBe('2000');
    expect(await journals()).toBe(2);
  });

  it('refuses a journal that does not balance, and stores nothing', async () => {
    const body = capital('1000');
    const unbalanced = {
      ...body,
      lines: [line('571', '1000', '0'), line('101', '0', '900')],
    };
    const answer = await send('post', ROUTES.journals, unbalanced);
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe(LEDGER_ERRORS.JOURNAL_INVALID);
    for (const wrong of [
      { ...body, lines: [{ ...line('571', '1000', '0'), debit: 1000 }] },
      { ...body, postingDate: '01/02/2026' },
      { ...body, requestId: 'mine' },
    ]) {
      expect((await send('post', ROUTES.journals, wrong)).status).toBe(400);
    }
    expect(await journals()).toBe(0);
  });

  it('reverses a journal once, and keeps both', async () => {
    const journal = await post(capital('1000'));
    const route = at(ROUTES.reverse, journal.id);
    const body = { postingDate: journal.postingDate };
    const key = randomUUID();
    const answer = await send('post', route, body, { key });
    expect(answer.status).toBe(201);
    const reversal = journalView.parse(answer.body);
    expect(reversal).toMatchObject({
      reversalOf: journal.id,
      lines: [{ credit: '1000' }, { debit: '1000' }],
    });
    expect((await send('post', route, body, { key })).body).toEqual(
      answer.body,
    );
    const twice = await send('post', route, body);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe(LEDGER_ERRORS.ALREADY_REVERSED);
    expect(await journals()).toBe(2);
  });

  it('closes periods in order, and takes nothing in a closed one', async () => {
    const early = await change(ROUTES.close, 1);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(LEDGER_ERRORS.PERIOD_CHANGE_INVALID);

    expect((await change(ROUTES.softClose, 0)).body.status).toBe('SOFT_CLOSED');
    expect((await change(ROUTES.open, 0)).body.status).toBe('OPEN');
    expect((await change(ROUTES.close, 0)).body.status).toBe('CLOSED');
    const late = await send('post', ROUTES.journals, capital('1000'));
    expect(late.status).toBe(409);
    expect(late.body.code).toBe(LEDGER_ERRORS.PERIOD_CLOSED);
    const unknown = await send('post', at(ROUTES.close, randomUUID()));
    expect(unknown.status).toBe(404);
  });

  it('reopens a closed period only with a step-up, by no other route', async () => {
    await change(ROUTES.close, 0);
    for (const route of [ROUTES.open, ROUTES.softClose]) {
      const around = await change(route, 0);
      expect(around.status).toBe(409);
      expect(around.body.code).toBe(LEDGER_ERRORS.PERIOD_CHANGE_INVALID);
    }
    const without = await send('post', at(ROUTES.reopen, periodId(0)), {
      to: 'OPEN',
    });
    expect(without.status).toBe(403);
    expect(without.body.code).toBe(STEP_UP_REFUSALS.REQUIRED);
    expect((await listPeriods())[0]?.status).toBe('CLOSED');

    const reopened = await reopen(0, 'SOFT_CLOSED');
    expect(reopened.status).toBe(200);
    expect(reopened.body.status).toBe('SOFT_CLOSED');
  });

  it('says which month is reopened before it is confirmed', async () => {
    await change(ROUTES.close, 0);
    const started = await startStepUp(server, await personAuth(owner), {
      action: REOPEN,
      businessId: scope.businessId,
      params: { periodId: periodId(0) },
      body: { to: 'OPEN' },
      idempotencyKey: randomUUID(),
    });
    const month = new Intl.DateTimeFormat('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(periods[0]?.startDate ?? ''));
    expect(started.summary).toBe(
      `Reopen ${month} in the books of Ada Boutique to every posting: figures already reported can change`,
    );
  });

  it('opens the fiscal year that follows, and no other', async () => {
    const last = periods.at(-1)?.endDate ?? '';
    const next = new Date(`${last}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const startDate = next.toISOString().slice(0, 10);
    const answer = await send('post', ROUTES.fiscalYears, { startDate });
    expect(answer.status).toBe(201);
    const year = fiscalYearOpened.parse(answer.body);
    expect(year.startDate).toBe(startDate);
    expect(year.periods).toHaveLength(12);
    expect(await listPeriods()).toHaveLength(periods.length + 12);
    const again = await send('post', ROUTES.fiscalYears, { startDate });
    expect(again.status).toBe(422);
    expect(again.body.code).toBe(LEDGER_ERRORS.FISCAL_YEAR_INVALID);
  });

  it('records opening balances, then replaces only the ones that were read', async () => {
    const none = await send('get', ROUTES.openingBalances);
    expect(openingBalancesView.parse(none.body).opening).toBeNull();
    const opening = (amount: string, replaces: string | null) => ({
      asOf: periods[0]?.startDate,
      lines: [
        {
          accountId: account('571'),
          branchId: main,
          debit: amount,
          credit: '0',
        },
      ],
      difference: { accountId: account('101'), branchId: main },
      replaces,
    });
    const first = await send(
      'put',
      ROUTES.openingBalances,
      opening('5000', null),
    );
    expect(first.status).toBe(200);
    const posted = openingBalancesPosted.parse(first.body);
    expect(posted).toMatchObject({
      replacements: 0,
      difference: { amount: '5000', side: 'credit' },
      reversal: null,
      replayed: false,
    });
    const blind = await send(
      'put',
      ROUTES.openingBalances,
      opening('6000', null),
    );
    expect(blind.status).toBe(409);
    expect(blind.body.code).toBe(LEDGER_ERRORS.OPENING_BALANCES_EXIST);

    const second = await send(
      'put',
      ROUTES.openingBalances,
      opening('6000', posted.journal.id),
    );
    expect(openingBalancesPosted.parse(second.body)).toMatchObject({
      replacements: 1,
      reversal: { reversalOf: posted.journal.id },
    });
    const stands = await send('get', ROUTES.openingBalances);
    expect(
      openingBalancesView.parse(stands.body).opening?.journal.lines[0]?.debit,
    ).toBe('6000');
  });

  it('records a company’s starting money on 101 and 4621, then replaces it once (ADR 0142)', async () => {
    const none = await send('get', ROUTES.startingMoney);
    expect(startingMoneyView.parse(none.body).startingMoney).toBeNull();
    const starting = (amount: string, replaces: string | null) => ({
      date: periods[0]?.startDate,
      capital: [{ accountId: account('571'), branchId: main, amount }],
      // The first month's rent, paid by a shareholder.
      costs: [
        {
          accountId: account('622'),
          branchId: main,
          amount: '150000',
          memo: 'Rent',
        },
      ],
      replaces,
    });
    const first = await send(
      'post',
      ROUTES.startingMoney,
      starting('500000', null),
    );
    expect(first.status).toBe(201);
    const posted = startingMoneyPosted.parse(first.body);
    expect(posted).toMatchObject({
      replacements: 0,
      mayReplace: true,
      reversal: null,
      replayed: false,
    });
    // A SARL is a company: its capital is 101, and what it owes for the rent is 4621.
    expect(
      posted.journal.lines.map((one) => [one.accountId, one.debit, one.credit]),
    ).toEqual([
      [account('571'), '500000', '0'],
      [account('101'), '0', '500000'],
      [account('622'), '150000', '0'],
      [account('4621'), '0', '150000'],
    ]);

    const blind = await send(
      'post',
      ROUTES.startingMoney,
      starting('600000', null),
    );
    expect(blind.status).toBe(409);
    expect(blind.body.code).toBe(LEDGER_ERRORS.STARTING_MONEY_EXISTS);

    const second = await send(
      'post',
      ROUTES.startingMoney,
      starting('600000', posted.journal.id),
    );
    expect(startingMoneyPosted.parse(second.body)).toMatchObject({
      replacements: 1,
      mayReplace: false,
      reversal: { reversalOf: posted.journal.id },
    });
    const third = await send(
      'post',
      ROUTES.startingMoney,
      starting('700000', startingMoneyPosted.parse(second.body).journal.id),
    );
    expect(third.status).toBe(409);
    expect(third.body.code).toBe(LEDGER_ERRORS.STARTING_MONEY_NOT_REPLACEABLE);
    const stands = await send('get', ROUTES.startingMoney);
    expect(
      startingMoneyView.parse(stands.body).startingMoney?.journal.lines[0]
        ?.debit,
    ).toBe('600000');
  });

  it('refuses starting money without the permission, and money dated after today', async () => {
    const body = {
      date: periods[0]?.startDate,
      capital: [{ accountId: account('571'), branchId: main, amount: '1000' }],
      costs: [],
      replaces: null,
    };
    const denied = await send('post', ROUTES.startingMoney, body, {
      permissions: ['accounts:view', 'journals:create'],
    });
    expect(denied.status).toBe(403);
    const later = await send('post', ROUTES.startingMoney, {
      ...body,
      date: '2999-01-01',
    });
    expect(later.status).toBe(422);
    expect(later.body).toMatchObject({
      code: LEDGER_ERRORS.STARTING_MONEY_INVALID,
    });
    expect(await journals()).toBe(0);
  });

  it('lists what could not be posted, and tries it again', async () => {
    await server.parts.core.ledger.postEvent({
      scope,
      intent: {
        eventId: randomUUID(),
        eventType: 'sales.nothing.known',
        product: 'sales',
        documentType: 'sales.invoice',
        documentId: 'INV-1',
        journalType: 'SALES',
        documentDate: periods[0]?.startDate ?? '',
        currency: 'XAF',
        exchangeRate: '1',
        branchId: main,
        lines: [{ kind: 'line.unknown', amount: '7777.77' }],
      },
    });
    const answer = await send('get', ROUTES.exceptions);
    const [found] = postingExceptionList.parse(answer.body).exceptions;
    expect(found).toMatchObject({
      documentId: 'INV-1',
      reason: 'rule_missing',
      attempts: 1,
    });
    // A full stop is in no id or date: only the amount could bring it.
    expect(JSON.stringify(answer.body)).not.toContain('7777.77');

    const route = at(ROUTES.retryException, found?.id ?? '');
    const retried = await send('post', route);
    expect(retried.status).toBe(200);
    expect(exceptionRetried.parse(retried.body)).toEqual({
      outcome: 'exception',
      journalId: null,
      reason: 'rule_missing',
    });
    const again = await send('get', ROUTES.exceptions);
    expect(again.body.exceptions[0].attempts).toBe(2);
  });

  it('is refused without the permission, from the token and from the role', async () => {
    const viewer = await member('viewer');
    const journal = await post(capital('1000'));
    const asOf = periods[0]?.startDate;
    const requests: ['get' | 'post' | 'put', string, object | undefined][] = [
      ['post', ROUTES.journals, capital('1000')],
      ['post', at(ROUTES.reverse, journal.id), { postingDate: asOf }],
      ['post', ROUTES.fiscalYears, { startDate: asOf }],
      ['post', at(ROUTES.softClose, periodId(0)), undefined],
      ['post', at(ROUTES.open, periodId(0)), undefined],
      ['post', at(ROUTES.close, periodId(0)), undefined],
      ['post', at(ROUTES.reopen, periodId(0)), { to: 'OPEN' }],
      [
        'put',
        ROUTES.openingBalances,
        {
          asOf,
          lines: [
            {
              accountId: account('571'),
              branchId: main,
              debit: '1',
              credit: '0',
            },
          ],
          difference: null,
          replaces: null,
        },
      ],
      ['post', at(ROUTES.retryException, randomUUID()), undefined],
    ];
    for (const [method, route, body] of requests) {
      expect((await send(method, route, body, { who: viewer })).status).toBe(
        403,
      );
      const permissions = ['accounts:view', 'journals:view', 'periods:view'];
      const fromToken = await send(method, route, body, { permissions });
      expect(fromToken.status).toBe(403);
      expect(fromToken.body.code).not.toBe(STEP_UP_REFUSALS.REQUIRED);
    }
    for (const route of [
      ROUTES.periods,
      ROUTES.exceptions,
      ROUTES.openingBalances,
      at(ROUTES.journal, journal.id),
    ]) {
      expect(
        (await send('get', route, undefined, { who: viewer })).status,
      ).toBe(200);
      expect(
        (await send('get', route, undefined, { permissions: [] })).status,
      ).toBe(403);
    }
    expect(await journals()).toBe(1);
  });

  it('keeps someone limited to a branch to the journals of that branch', async () => {
    const other = await server.parts.core.locations.createBranch({
      ...acting(),
      name: 'Bonaberi',
      code: 'BONA',
    });
    const who = await member('accountant', [main]);
    const elsewhere = {
      ...capital('1000'),
      lines: [
        line('571', '1000', '0', '1000', other.id),
        line('521', '0', '1000', '-1000', other.id),
      ],
    };
    const refused = await send('post', ROUTES.journals, elsewhere, { who });
    expect(refused.status).toBe(403);
    const journal = await post(elsewhere);
    const hidden = await send(
      'get',
      at(ROUTES.journal, journal.id),
      undefined,
      {
        who,
      },
    );
    expect(hidden.status).toBe(404);
  });

  it('writes what people do in the trail of the business, never an amount', async () => {
    const journal = await post(capital('987654'));
    await change(ROUTES.close, 0);
    await reopen(0, 'OPEN');
    const { rows } = await server.schema.admin.query(
      `select actor_id, action, entity_type, entity_id, details
         from ${server.schema.name}.audit_events
        where business_id = $1
          and entity_type in ('core.journal', 'core.period')
        order by sequence`,
      [scope.businessId],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        actor_id: owner.userId,
        action: 'create',
        entity_type: 'core.journal',
        entity_id: journal.id,
        details: expect.objectContaining({ number: journal.number }),
      }),
      expect.objectContaining({
        entity_type: 'core.period',
        details: expect.objectContaining({ from: 'OPEN', to: 'CLOSED' }),
      }),
      expect.objectContaining({
        entity_type: 'core.period',
        details: expect.objectContaining({
          from: 'CLOSED',
          to: 'OPEN',
          stepUpId: expect.any(String),
        }),
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain('987654');
  });

  /**
   * Euros held at the start of the first period, at 655: 10 owed by a
   * customer, 5 in the bank, and 10 borrowed (ADR 0119).
   */
  const holdEuros = async () => {
    const contactId = randomUUID();
    await server.parts.core.contacts.createContact({
      ...acting(),
      contactId,
      fields: { kind: 'person', name: 'Dee Example', roles: ['customer'] },
      occurredAt: new Date().toISOString(),
    });
    await post({
      journalType: 'GENERAL',
      postingDate: periods[0]?.startDate ?? '',
      currency: 'EUR',
      exchangeRate: '655',
      lines: [
        { ...line('411', '6550', '0', '10'), contactId },
        line('521', '3275', '0', '5'),
        line('162', '0', '6550', '-10'),
        line('101', '0', '3275', '-5'),
      ],
    });
  };
  const revalue = (body: object, options?: Parameters<typeof send>[3]) =>
    send('post', ROUTES.revaluations, body, options);
  const monthEnd = () => ({
    asOf: periods[0]?.endDate ?? '',
    rates: { EUR: '660' },
  });

  it('revalues foreign money at a period end by the country’s rules, once for one key', async () => {
    await holdEuros();
    const key = randomUUID();
    const answer = await revalue(monthEnd(), { key });
    expect(answer.status).toBe(201);
    const done = revaluationDone.parse(answer.body);
    // Cameroon: the customer's 50 to a conversion difference, reversed the
    // next day; the bank's 25 realised; the loan left out, and said so.
    expect(
      [...done.journals, ...done.reversals].map((journal) => [
        journal.number,
        journal.postingDate,
        journal.lines.map((entry) => [entry.debit, entry.credit]),
      ]),
    ).toEqual([
      [
        'FX-000001',
        periods[0]?.endDate,
        [
          ['50', '0'],
          ['25', '0'],
          // The other sides, by role: the gain, then the conversion difference.
          ['0', '25'],
          ['0', '50'],
        ],
      ],
      [
        'FX-000002',
        periods[1]?.startDate,
        [
          ['0', '50'],
          ['50', '0'],
        ],
      ],
    ]);
    expect(
      done.journals[0]?.lines.map((entry) => entry.accountId).sort(),
    ).toEqual(
      [account('411'), account('521'), account('4791'), account('776')].sort(),
    );
    expect(done.notRevalued).toEqual([
      {
        accountId: account('162'),
        currency: 'EUR',
        reason: 'spread_over_term',
      },
    ]);
    expect(done.replayed).toBe(false);
    expect(await journals()).toBe(3);

    // The same key gives the same answer, and posts nothing more.
    expect((await revalue(monthEnd(), { key })).body).toEqual(answer.body);
    // A new one finds nothing left to revalue at the same rate.
    const again = revaluationDone.parse((await revalue(monthEnd())).body);
    expect(again).toMatchObject({ journals: [], reversals: [] });
    expect(again.notRevalued).toEqual(done.notRevalued);
    expect(await journals()).toBe(3);
  });

  it('refuses a revaluation it cannot do, and stores nothing', async () => {
    await holdEuros();
    for (const [body, code] of [
      [{ ...monthEnd(), rates: {} }, LEDGER_ERRORS.REVALUATION_INVALID],
      [
        { ...monthEnd(), asOf: periods[0]?.startDate ?? '' },
        LEDGER_ERRORS.REVALUATION_INVALID,
      ],
      [
        { ...monthEnd(), rates: { XAF: '1' } },
        LEDGER_ERRORS.REVALUATION_INVALID,
      ],
    ] as const) {
      const answer = await revalue(body);
      expect(answer.status).toBe(422);
      expect(answer.body.code).toBe(code);
    }
    for (const wrong of [
      { ...monthEnd(), rates: { EUR: 660 } },
      { ...monthEnd(), rates: { EURO: '660' } },
      { ...monthEnd(), asOf: '31/01/2026' },
      { ...monthEnd(), requestId: 'mine' },
    ]) {
      expect((await revalue(wrong)).status).toBe(400);
    }
    const without = await revalue(monthEnd(), {
      permissions: ALL.filter((name) => name !== 'journals:create'),
    });
    expect(without.status).toBe(403);
    // Someone limited to a branch revalues none of the business's money.
    const limited = await revalue(monthEnd(), {
      who: await member('accountant', [main]),
    });
    expect(limited.status).toBe(403);
    expect(await journals()).toBe(1);
  });

  it('records each revaluation journal in the trail, never an amount or a rate', async () => {
    await holdEuros();
    const done = revaluationDone.parse(
      (await revalue({ ...monthEnd(), rates: { EUR: '661.37' } })).body,
    );
    const { rows } = await server.schema.admin.query(
      `select entity_id, details from ${server.schema.name}.audit_events
        where business_id = $1 and entity_type = 'core.journal'
          and details ? 'revaluation'
        order by sequence`,
      [scope.businessId],
    );
    expect(rows).toEqual([
      {
        entity_id: done.journals[0]?.id,
        details: expect.not.objectContaining({ reversal: true }),
      },
      {
        entity_id: done.reversals[0]?.id,
        details: expect.objectContaining({ revaluation: true, reversal: true }),
      },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/661|6550|3275/);
  });

  /** "/route?from=..." */
  const asking = (route: string, query: Record<string, string>) =>
    `${route}?${new URLSearchParams(query)}`;
  const first = () => ({
    from: periods[0]?.startDate ?? '',
    to: periods[0]?.endDate ?? '',
  });

  it('lists journals the latest first, a page at a time', async () => {
    const posted = [
      await post(capital('1000')),
      await post(capital('2000')),
      await post({ ...capital('3000'), postingDate: first().to }),
    ];
    const read = async (query: object) => {
      const answer = await send(
        'get',
        asking(ROUTES.journals, { ...first(), ...query }),
      );
      expect(answer.status).toBe(200);
      return journalPage.parse(answer.body);
    };
    const page = await read({ limit: '2' });
    expect(page.journals.map(({ total }) => total)).toEqual(['3000', '2000']);
    // One posted in between comes first, and moves nothing.
    await post({ ...capital('4000'), postingDate: first().to });
    const next = await read({ limit: '2', after: page.next ?? '' });
    expect(next).toEqual({
      journals: [
        expect.objectContaining({
          id: posted[0]?.id,
          number: posted[0]?.number,
          total: '1000',
          reversalOf: null,
        }),
      ],
      next: null,
    });
    expect((await read({ journalType: 'SALES' })).journals).toEqual([]);

    const wrong = await send(
      'get',
      asking(ROUTES.journals, { from: first().to, to: first().from }),
    );
    expect(wrong.status).toBe(400);
    expect((await send('get', ROUTES.journals)).status).toBe(400);
  });

  it('gives the reports on what was posted', async () => {
    await post(capital('250000'));
    // Some of it is spent on rent.
    await post({
      ...capital('0'),
      postingDate: first().to,
      lines: [line('622', '40000', '0'), line('571', '0', '40000')],
    });
    const get = async (route: string, query: Record<string, string>) => {
      const answer = await send('get', asking(route, query));
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
      return answer.body;
    };

    const trial = trialBalanceView.parse(
      await get(REPORTS.trialBalance, first()),
    );
    expect(trial).toMatchObject({ balanced: true, currency: 'XAF' });
    expect(trial.rows.find(({ code }) => code === '571')).toMatchObject({
      movement: { debit: '250000', credit: '40000' },
      closing: { debit: '210000', credit: '0' },
    });
    expect(
      profitAndLossView.parse(await get(REPORTS.profitAndLoss, first())),
    ).toMatchObject({ expenses: { total: '40000' }, result: '-40000' });
    expect(
      balanceSheetView.parse(
        await get(REPORTS.balanceSheet, { asOf: first().to }),
      ),
    ).toMatchObject({
      totalAssets: '210000',
      totalLiabilitiesAndEquity: '210000',
      resultNotClosed: '-40000',
      balanced: true,
    });
    expect(
      generalLedgerView
        .parse(await get(REPORTS.generalLedger, first()))
        .accounts.map(({ code }) => code),
    ).toEqual(['101', '571', '622']);
    const statement = generalLedgerView.parse(
      await get(REPORTS.accountStatement, {
        accountId: account('571'),
        from: first().to,
        to: first().to,
      }),
    );
    expect(statement.accounts).toEqual([
      expect.objectContaining({
        code: '571',
        opening: '250000',
        entries: [expect.objectContaining({ credit: '40000' })],
        closing: '210000',
      }),
    ]);
  });

  it('refuses a report over part of a period, and lines over more than a year', async () => {
    const partly = await send(
      'get',
      asking(REPORTS.trialBalance, { ...first(), to: first().from }),
    );
    expect(partly.status).toBe(422);
    expect(partly.body.code).toBe(LEDGER_ERRORS.REPORT_INVALID);
    const long = { from: '2025-01-01', to: '2026-12-31' };
    expect(
      (await send('get', asking(REPORTS.generalLedger, long))).status,
    ).toBe(400);
  });

  it('keeps the list and the reports to who may see them, and to their branch', async () => {
    const other = await server.parts.core.locations.createBranch({
      ...acting(),
      name: 'Bonaberi',
      code: 'BONA',
    });
    const there = await post({
      ...capital('0'),
      lines: [
        line('571', '7000', '0', '7000', other.id),
        line('101', '0', '7000', '-7000', other.id),
      ],
    });
    const here = await post(capital('1000'));
    const who = await member('accountant', [main]);

    const listed = await send(
      'get',
      asking(ROUTES.journals, first()),
      undefined,
      { who },
    );
    expect(journalPage.parse(listed.body).journals.map(({ id }) => id)).toEqual(
      [here.id],
    );
    expect(JSON.stringify(listed.body)).not.toContain(there.id);

    const trial = (query: object, options: object) =>
      send(
        'get',
        asking(REPORTS.trialBalance, { ...first(), ...query }),
        undefined,
        options,
      );
    expect((await trial({}, { who })).status).toBe(403);
    expect((await trial({ branchId: other.id }, { who })).status).toBe(403);
    const own = await trial({ branchId: main }, { who });
    expect(trialBalanceView.parse(own.body).totals.movement.debit).toBe('1000');

    const cashier = await member('cashier');
    for (const route of [
      asking(ROUTES.journals, first()),
      asking(REPORTS.trialBalance, first()),
      asking(REPORTS.profitAndLoss, first()),
      asking(REPORTS.balanceSheet, { asOf: first().to }),
      asking(REPORTS.generalLedger, first()),
      asking(REPORTS.accountStatement, {
        ...first(),
        accountId: account('571'),
      }),
    ]) {
      const needed = route.startsWith(ROUTES.journals)
        ? 'journals:view'
        : 'reports:view';
      const permissions = ALL.filter((permission) => permission !== needed);
      for (const options of [{ who: cashier }, { permissions }]) {
        expect((await send('get', route, undefined, options)).status).toBe(403);
      }
    }
  });

  /**
   * ⚑ core.journal.posted (ADR 0113): written before the code and merged
   * marked `it.failing`. The implementation PR turns each into `it` and
   * changes nothing else here.
   */
  const announcements = async () => {
    const { rows } = await server.schema.admin.query(
      `select id, topic, payload, tenant_id, business_id, headers, occurred_at
         from ${server.schema.name}.outbox
        where business_id = $1 and topic = $2
        order by occurred_at, id`,
      [scope.businessId, coreJournalPosted.topic],
    );
    return rows.map((row) => {
      const read = coreJournalPosted.parse({
        id: row.id,
        topic: row.topic,
        payload: row.payload,
        tenantId: row.tenant_id,
        businessId: row.business_id,
        headers: row.headers,
        occurredAt: new Date(row.occurred_at).toISOString(),
      });
      if (!read.ok) throw read.error;
      return read.value;
    });
  };

  it('announces each journal on core’s outbox, once, in its business', async () => {
    const key = randomUUID();
    const journal = await post(capital('1000'), { key });
    await post(capital('1000'), { key });
    const route = at(ROUTES.reverse, journal.id);
    const body = { postingDate: journal.postingDate };
    const reversalKey = randomUUID();
    const reversal = journalView.parse(
      (await send('post', route, body, { key: reversalKey })).body,
    );
    await send('post', route, body, { key: reversalKey });

    const announced = await announcements();
    expect(announced.map((event) => event.payload)).toEqual([
      {
        journalId: journal.id,
        number: journal.number,
        journalType: 'GENERAL',
        postingDate: journal.postingDate,
        documentDate: journal.documentDate,
        periodId: journal.periodId,
        currency: 'XAF',
        source: expect.objectContaining({
          product: 'core',
          documentType: 'journal.manual',
        }),
        reversalOf: null,
      },
      expect.objectContaining({
        journalId: reversal.id,
        number: reversal.number,
        reversalOf: journal.id,
      }),
    ]);
    for (const event of announced) {
      expect(event).toMatchObject({
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        version: 1,
      });
    }
    expect(new Set(announced.map((event) => event.id)).size).toBe(2);
  });

  it('announces nothing for a journal that is not kept, and the next one once', async () => {
    const name = server.schema.name;
    // The audit trail refuses the journal's record, after the journal and
    // its announcement were written in the same transaction.
    await server.schema.admin.query(
      `create function ${name}.refuse_journal_audit() returns trigger
         language plpgsql as $$
       begin
         if new.entity_type = 'core.journal' then
           raise exception 'the audit log is down (a test)';
         end if;
         return new;
       end $$;
       create trigger refuse_journal_audit before insert on ${name}.audit_events
         for each row execute function ${name}.refuse_journal_audit();`,
    );
    try {
      const refused = await send('post', ROUTES.journals, capital('1000'));
      expect(refused.status).toBe(500);
    } finally {
      await server.schema.admin.query(
        `drop trigger refuse_journal_audit on ${name}.audit_events;
         drop function ${name}.refuse_journal_audit();`,
      );
    }
    expect(await journals()).toBe(0);
    expect(await announcements()).toEqual([]);

    const journal = await post(capital('1000'));
    expect(
      (await announcements()).map((event) => event.payload.journalId),
    ).toEqual([journal.id]);
  });

  it('announces opening balances, and the reversal and journal that replace them', async () => {
    const opening = (amount: string, replaces: string | null) => ({
      asOf: periods[0]?.startDate,
      lines: [
        {
          accountId: account('571'),
          branchId: main,
          debit: amount,
          credit: '0',
        },
      ],
      difference: { accountId: account('101'), branchId: main },
      replaces,
    });
    const first = openingBalancesPosted.parse(
      (await send('put', ROUTES.openingBalances, opening('5000', null))).body,
    );
    expect(
      (await announcements()).map((event) => event.payload.journalId),
    ).toEqual([first.journal.id]);
    const second = openingBalancesPosted.parse(
      (
        await send(
          'put',
          ROUTES.openingBalances,
          opening('6000', first.journal.id),
        )
      ).body,
    );
    const announced = (await announcements()).map((event) => event.payload);
    expect(announced).toHaveLength(3);
    expect(announced[1]?.reversalOf).toBe(first.journal.id);
    expect(announced[2]?.journalId).toBe(second.journal.id);
  });
});
