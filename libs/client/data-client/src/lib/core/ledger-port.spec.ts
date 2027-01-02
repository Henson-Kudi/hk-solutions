import { IDEMPOTENCY_KEY_HEADER } from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { ApiProblem } from '../errors';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import { FakeLedger } from './fake-ledger';
import { httpLedger } from './ledger-port';

// Every value is made up.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const place = { businessId: BUSINESS };
const BRANCH = '01940000-0000-7000-8000-00000000000a';
const CASH = '01940000-0000-7000-8000-0000000000c1';
const BANK = '01940000-0000-7000-8000-0000000000c2';
const FEES = '01940000-0000-7000-8000-0000000000e1';

const client = (fetch: typeof globalThis.fetch) =>
  createApiClient({
    transport: createTransport({ baseUrl: '', fetch }),
    session: { accessToken: async () => 'token', renew: async () => null },
  });

const problemOf = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    return error instanceof ApiProblem ? error.problem : String(error);
  }
  return 'nothing was thrown';
};

const request = (amount = '500000', replaces: string | null = null) => ({
  date: '2027-01-02',
  capital: [{ accountId: CASH, branchId: BRANCH, amount }],
  costs: [
    { accountId: FEES, branchId: BRANCH, amount: '85000', memo: 'Notary' },
  ],
  replaces,
});

describe('the ledger over HTTP', () => {
  it('reads and records the starting money in the business, the write with its key', async () => {
    const ledger = new FakeLedger();
    const posted = await ledger.postStartingMoney(place, request(), 'seed');
    const { fetch, asked } = recordingFetch(
      json(200, { startingMoney: null }),
      json(201, posted),
    );
    const http = httpLedger(client(fetch));
    expect(await http.startingMoney(place)).toEqual({ startingMoney: null });
    expect(await http.postStartingMoney(place, request(), 'money-key')).toEqual(
      posted,
    );
    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'GET /v1/ledger/starting-money',
      'POST /v1/ledger/starting-money',
    ]);
    for (const each of asked)
      expect(each.init.headers).toMatchObject({ 'x-business-id': BUSINESS });
    expect(asked[1]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: 'money-key',
    });
    expect(JSON.parse(String(asked[1]?.init.body))).toEqual(request());
  });
});

describe('the fake ledger', () => {
  it('records each pair of lines, and answers the same figures without posting', async () => {
    const ledger = new FakeLedger({
      capitalAccountId: 'capital',
      owedAccountId: 'owed',
    });
    const first = await ledger.postStartingMoney(place, request(), 'a');
    expect(
      first.journal.lines.map((l) => [l.accountId, l.debit, l.credit]),
    ).toEqual([
      [CASH, '500000', '0'],
      ['capital', '0', '500000'],
      [FEES, '85000', '0'],
      ['owed', '0', '85000'],
    ]);
    const again = await ledger.postStartingMoney(
      place,
      request('500000', first.journal.id),
      'b',
    );
    expect(again).toMatchObject({ replayed: true, journal: first.journal });
    expect(ledger.posted).toHaveLength(1);
    expect((await ledger.startingMoney(place)).startingMoney).toMatchObject({
      replacements: 0,
      mayReplace: true,
    });
  });

  it('asks other figures to name what they replace, and replaces once', async () => {
    const ledger = new FakeLedger();
    const first = await ledger.postStartingMoney(place, request(), 'a');
    expect(
      await problemOf(() =>
        ledger.postStartingMoney(place, request('600000'), 'b'),
      ),
    ).toMatchObject({
      status: 409,
      code: 'LEDGER_STARTING_MONEY_EXISTS',
      details: { journalId: first.journal.id },
    });
    const second = await ledger.postStartingMoney(
      place,
      request('600000', first.journal.id),
      'c',
    );
    expect(second).toMatchObject({ replacements: 1, mayReplace: false });
    expect(second.reversal?.reversalOf).toBe(first.journal.id);
    expect(
      await problemOf(() =>
        ledger.postStartingMoney(
          place,
          request('700000', second.journal.id),
          'd',
        ),
      ),
    ).toMatchObject({ code: 'LEDGER_STARTING_MONEY_NOT_REPLACEABLE' });
  });

  it('refuses nothing to record, an account twice, and a date after today', async () => {
    const ledger = new FakeLedger({ today: '2027-01-02' });
    const reason = async (body: ReturnType<typeof request>) =>
      (
        (await problemOf(() => ledger.postStartingMoney(place, body, 'x'))) as {
          details?: { reason?: string };
        }
      ).details?.reason;
    expect(await reason({ ...request(), capital: [], costs: [] })).toBe(
      'nothing',
    );
    expect(await reason({ ...request(), date: '2027-01-03' })).toBe(
      'date_in_future',
    );
    expect(
      await reason({
        ...request(),
        capital: [
          { accountId: CASH, branchId: BRANCH, amount: '1' },
          { accountId: CASH, branchId: BRANCH, amount: '2' },
        ],
      }),
    ).toBe('line_repeated');
    expect(
      await reason({
        ...request(),
        capital: [
          { accountId: CASH, branchId: BRANCH, amount: '1' },
          { accountId: BANK, branchId: BRANCH, amount: '2' },
        ],
      }),
    ).toBeUndefined();
  });
});
