import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  testAccount,
  type Account,
} from '@hk/core/accounts/domain';
import { isDomainError, localizedText } from '@hk/platform/universal';
import {
  contactOpeningEventId,
  planContactOpening,
  type ContactOpeningInput,
} from './contact-opening';
import { LEDGER_ERRORS } from './errors';
import { findJournalIssues } from './journal';
import {
  TEST_CONTACT_IDS,
  TEST_FX_IDS,
  createTestFxChart,
  createTestPeriods,
  testPeriodId,
  testPostingContext,
} from './test-ledger';

/**
 * FAILURE-PATH TESTS FOR A CONTACT'S OPENING BALANCE (ADR 0035). They were
 * written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const CUSTOMER = TEST_CONTACT_IDS.customer;
const SUPPLIER = TEST_CONTACT_IDS.supplier;
const CAPITAL = id(0x32);
const RESULT = id(0x33);
/** Receivables of group companies: an account of receivables like 12. */
const GROUP = id(0x1201);

const chartWithEquity = (): Account[] => [
  ...createTestFxChart(),
  testAccount({
    id: CAPITAL,
    code: '32',
    name: localizedText('Owner’s capital', 'Compte de l’exploitant'),
    type: 'EQUITY',
    parentId: IDS.equity,
  }),
  testAccount({
    id: RESULT,
    code: '33',
    name: localizedText('Result of the year', 'Résultat de l’exercice'),
    type: 'EQUITY',
    parentId: IDS.equity,
    systemRole: 'equity.current_year_result',
  }),
  testAccount({
    id: GROUP,
    code: '121',
    name: localizedText('Receivables, group', 'Clients, groupe'),
    parentId: IDS.assets,
    subtype: 'AR',
  }),
];

const context = (overrides: Parameters<typeof testPostingContext>[0] = {}) =>
  testPostingContext({ chart: chartWithEquity(), ...overrides });

const input = (
  overrides: Partial<ContactOpeningInput> = {},
): ContactOpeningInput => ({
  contactId: CUSTOMER,
  kind: 'customer',
  collectiveAccountId: null,
  amount: '150.00',
  side: 'owed_to_us',
  offsetAccountId: CAPITAL,
  branchId: TEST_BRANCH_1,
  postingDate: '2026-03-20',
  ...overrides,
});

const plan = (
  overrides: Partial<ContactOpeningInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
) => planContactOpening(input(overrides), context(options));

const linesOf = (overrides: Partial<ContactOpeningInput> = {}) => {
  const result = plan(overrides);
  if (!result.ok) throw result.error;
  return result.value.lines.map((line) => [
    line.accountId,
    line.debit,
    line.credit,
    line.contactId ?? null,
  ]);
};

const reasonOf = (
  overrides: Partial<ContactOpeningInput> = {},
  options: Parameters<typeof testPostingContext>[0] = {},
): string => {
  const result = plan(overrides, options);
  if (result.ok) return 'it was planned';
  const error = result.error;
  if (!isDomainError(error)) return 'not a domain error';
  return error.code === LEDGER_ERRORS.OPENING_INVALID
    ? String(error.details?.['reason'])
    : error.code;
};

describe('a contact’s opening balance', () => {
  it.failing(
    'of a customer who owes us is a debit on their account and a credit on the account chosen',
    () => {
      expect(linesOf()).toEqual([
        [IDS.receivables, '150.00', '0', CUSTOMER],
        [CAPITAL, '0', '150.00', null],
      ]);
    },
  );

  it.failing('of a customer we owe runs the other way', () => {
    expect(linesOf({ side: 'owed_by_us' })).toEqual([
      [IDS.receivables, '0', '150.00', CUSTOMER],
      [CAPITAL, '150.00', '0', null],
    ]);
  });

  it.failing(
    'of a supplier we owe is a credit on their account, against retained earnings when chosen',
    () => {
      expect(
        linesOf({
          contactId: SUPPLIER,
          kind: 'supplier',
          side: 'owed_by_us',
          offsetAccountId: IDS.retained,
        }),
      ).toEqual([
        [TEST_FX_IDS.payables, '0', '150.00', SUPPLIER],
        [IDS.retained, '150.00', '0', null],
      ]);
    },
  );

  it.failing('goes to the collective account the contact has chosen', () => {
    expect(linesOf({ collectiveAccountId: GROUP })[0]).toEqual([
      GROUP,
      '150.00',
      '0',
      CUSTOMER,
    ]);
  });

  it.failing(
    'is an OPENING journal of the contact, posted once per contact and kind',
    () => {
      const result = plan();
      if (!result.ok) throw result.error;
      expect(result.value).toMatchObject({
        journalType: 'OPENING',
        postingDate: '2026-03-20',
        documentDate: '2026-03-20',
        periodId: testPeriodId(3),
        currency: 'XTS',
        exchangeRate: '1',
        source: {
          product: 'core',
          documentType: 'contact.opening',
          documentId: CUSTOMER,
          eventId: contactOpeningEventId(CUSTOMER, 'customer'),
        },
      });
      expect(contactOpeningEventId(CUSTOMER, 'customer')).not.toBe(
        contactOpeningEventId(CUSTOMER, 'supplier'),
      );
      expect(findJournalIssues(result.value, context())).toEqual([]);
    },
  );

  it.failing.each([
    ['nothing', '0'],
    ['a negative amount', '-5.00'],
    ['more decimals than the currency has', '1.001'],
    ['words', 'a lot'],
    ['a number rather than text', 150 as unknown as string],
  ])('is refused for %s', (_what, amount) => {
    expect(reasonOf({ amount })).toBe('amount_invalid');
  });

  it.failing('is refused for a side that is neither way', () => {
    expect(reasonOf({ side: 'both' })).toBe('side_invalid');
  });

  it.failing.each([
    ['not in the chart', id(0x9999)],
    ['of suppliers, for a customer', TEST_FX_IDS.payables],
    ['not a customers’ account at all', IDS.bank],
  ])(
    'is refused when the contact’s collective account is %s',
    (_what, collectiveAccountId) => {
      expect(reasonOf({ collectiveAccountId })).toBe('collective_invalid');
    },
  );

  it.failing(
    'is refused when the chart has no account of the role and the contact has chosen none',
    () => {
      expect(
        reasonOf(
          { contactId: SUPPLIER, kind: 'supplier', side: 'owed_by_us' },
          {
            chart: chartWithEquity().filter(
              (account) => account.id !== TEST_FX_IDS.payables,
            ),
          },
        ),
      ).toBe('collective_invalid');
    },
  );

  it.failing.each([
    ['not in the chart', id(0x9999)],
    ['not an equity account', IDS.bank],
    ['income', IDS.sales],
    ['the result of the year, which closing computes', RESULT],
  ])('is refused when the other side is %s', (_what, offsetAccountId) => {
    expect(reasonOf({ offsetAccountId })).toBe('offset_invalid');
  });

  it.failing(
    'is refused when the other side is an equity account that cannot be posted to',
    () => {
      expect(reasonOf({ offsetAccountId: IDS.equity })).toBe(
        LEDGER_ERRORS.JOURNAL_INVALID,
      );
    },
  );

  it.failing.each([
    [
      'a closed period',
      {
        periods: createTestPeriods({ 3: 'CLOSED' }),
      },
      LEDGER_ERRORS.PERIOD_CLOSED,
    ],
    [
      'a period being closed',
      {
        periods: createTestPeriods({ 3: 'SOFT_CLOSED' }),
      },
      LEDGER_ERRORS.PERIOD_SOFT_CLOSED,
    ],
    ['a locked date', { lockDate: '2026-03-31' }, LEDGER_ERRORS.DATE_LOCKED],
  ])('is refused on a date in %s', (_what, options, code) => {
    expect(reasonOf({}, options)).toBe(code);
  });

  it.failing('is refused on a date no period holds', () => {
    expect(reasonOf({ postingDate: '2027-02-01' })).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
  });
});
