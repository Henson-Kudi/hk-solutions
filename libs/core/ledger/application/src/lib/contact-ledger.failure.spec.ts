import {
  TEST_ACCOUNT_IDS as ACCOUNTS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  TEST_FX_IDS,
  contactOpeningEventId,
  createTestFxChart,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError, localizedText } from '@hk/platform/universal';
import {
  createContactLedger,
  type ContactOpeningRequest,
} from './contact-ledger';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import type { Actor, BusinessScope } from './ports';

/**
 * FAILURE-PATH TESTS FOR POSTING A CONTACT'S OPENING BALANCE (ADR 0035).
 * They were written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const CUSTOMER = TEST_CONTACT_IDS.customer;
const SUPPLIER = TEST_CONTACT_IDS.supplier;
const CAPITAL = id(0x32);

const chartWithCapital = (): Account[] => [
  ...createTestFxChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: ACCOUNTS.equity,
  }),
];

const world = async () => {
  const store = createInMemoryLedgerStore();
  const profiles = createTestLedgerProfiles();
  const chart = createTestChartReader(chartWithCapital());
  const newId = sequentialIds(0x7);
  let today = '2026-03-20';
  const ledger = createLedger({
    ...store,
    chart,
    profiles,
    gate: createFakeLedgerGate(),
    newId,
  });
  await ledger.openFiscalYear({
    scope: SHOP,
    actor: owner,
    startDate: '2026-01-01',
  });
  const forContacts = createContactLedger({
    ledger: store.ledger,
    chart,
    profiles,
    newId,
    today: () => today,
  });
  const inShop = <T>(action: () => Promise<T>): Promise<T> =>
    store.unitOfWork.tenant(SHOP, action);
  const post = (overrides: Partial<ContactOpeningRequest> = {}) =>
    inShop(() =>
      forContacts.postOpeningBalance({
        contactId: CUSTOMER,
        kind: 'customer',
        collectiveAccountId: null,
        amount: '150.00',
        side: 'owed_to_us',
        offsetAccountId: CAPITAL,
        branchId: TEST_BRANCH_1,
        ...overrides,
      }),
    );
  const shares = (accountId: string) =>
    inShop(async () =>
      (await store.ledger.sumBalances({ accountId, byContact: true })).map(
        (total) => [total.contactId ?? null, total.debit, total.credit],
      ),
    );
  const nextOpeningNumber = () =>
    inShop(() => store.ledger.nextJournalNumber('OPENING'));
  return {
    store,
    ledger,
    inShop,
    post,
    shares,
    nextOpeningNumber,
    setToday: (date: string) => {
      today = date;
    },
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('posting a contact’s opening balance', () => {
  it('posts an OPENING journal: the customer’s share of receivables, and the capital', async () => {
    const made = await world();
    expect(await made.post()).toEqual({
      journalId: expect.any(String),
      journalNumber: 'OPENING-000001',
      replayed: false,
    });
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([
      [CUSTOMER, '150', '0'],
    ]);
    expect(await made.shares(CAPITAL)).toEqual([[null, '0', '150']]);
    expect(await made.ledger.verifyBalances({ scope: SHOP })).toEqual({
      matches: true,
      differences: [],
    });
  });

  it('dates it today, or on the day asked', async () => {
    const made = await world();
    made.setToday('2026-04-07');
    await made.post();
    await made.post({
      contactId: SUPPLIER,
      kind: 'supplier',
      side: 'owed_by_us',
      asOf: '2026-02-15',
    });
    const dates = await made.inShop(async () =>
      (
        await made.store.ledger.listLines({
          from: '2026-01-01',
          to: '2026-12-31',
        })
      )
        .filter((line) => line.lineNo === 1)
        .map((line) => [line.contactId, line.postingDate]),
    );
    expect(dates).toEqual([
      [SUPPLIER, '2026-02-15'],
      [CUSTOMER, '2026-04-07'],
    ]);
  });

  it('asked again with the same balance, posts nothing more and says so', async () => {
    const made = await world();
    const first = await made.post();
    expect(await made.post()).toEqual({ ...first, replayed: true });
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([
      [CUSTOMER, '150', '0'],
    ]);
    expect(await made.nextOpeningNumber()).toBe('OPENING-000002');
  });

  it('refuses a second, different opening balance for the same contact and kind', async () => {
    const made = await world();
    await made.post();
    expect(await errorOf(() => made.post({ amount: '200.00' }))).toBe(
      LEDGER_ERRORS.OPENING_EXISTS,
    );
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([
      [CUSTOMER, '150', '0'],
    ]);
  });

  it('takes one opening balance for each kind: a contact who is customer and supplier has two', async () => {
    const made = await world();
    await made.post();
    await made.post({ kind: 'supplier', side: 'owed_by_us' });
    expect(await made.shares(TEST_FX_IDS.payables)).toEqual([
      [CUSTOMER, '0', '150'],
    ]);
    expect(
      await made.inShop(() =>
        made.store.ledger.findEvent(
          contactOpeningEventId(CUSTOMER, 'supplier'),
        ),
      ),
    ).toMatchObject({ status: 'posted' });
  });

  it('refused, leaves no journal and uses no journal number', async () => {
    const made = await world();
    expect(
      await errorOf(() => made.post({ offsetAccountId: ACCOUNTS.bank })),
    ).toBe(LEDGER_ERRORS.OPENING_INVALID);
    expect(await made.nextOpeningNumber()).toBe('OPENING-000001');
    expect(await made.shares(ACCOUNTS.receivables)).toEqual([]);
  });

  it('refuses a date no period holds, and posts nothing', async () => {
    const made = await world();
    // Today is in 2026. The date was 2027-02-01 until ADR 0053, which has
    // the next fiscal year opened by the posting; 2028 is beyond it.
    expect(await errorOf(() => made.post({ asOf: '2028-02-01' }))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
    expect(await made.nextOpeningNumber()).toBe('OPENING-000001');
  });

  // Written before the code (ADR 0053): `it.failing` until the
  // implementation PR, which turns it into `it` and changes nothing else.
  it.failing(
    'opens the next fiscal year for a balance dated in it',
    async () => {
      const made = await world();
      expect(await made.post({ asOf: '2027-02-01' })).toMatchObject({
        journalNumber: 'OPENING-000001',
        replayed: false,
      });
      expect(
        await made.inShop(async () =>
          (await made.store.ledger.listFiscalYears())
            .map((year) => year.startDate)
            .sort(),
        ),
      ).toEqual(['2026-01-01', '2027-01-01']);
      // A date before the books began still opens nothing.
      expect(
        await errorOf(() =>
          made.post({
            contactId: SUPPLIER,
            kind: 'supplier',
            side: 'owed_by_us',
            asOf: '2025-12-31',
          }),
        ),
      ).toBe(LEDGER_ERRORS.PERIOD_NOT_FOUND);
    },
  );
});
