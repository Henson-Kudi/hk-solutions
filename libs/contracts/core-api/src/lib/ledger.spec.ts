import { CORE_PUBLIC_ROUTES } from './gateway';
import {
  CORE_LEDGER_ROUTES,
  LEDGER_PREFIX,
  postJournalRequest,
  postOpeningBalancesRequest,
  postStartingMoneyRequest,
  reopenPeriodRequest,
} from './ledger';

const ID = '018f0000-0000-7000-8000-00000000cc01';

const line = (debit: string, credit: string, amountTxn: string) => ({
  accountId: ID,
  branchId: ID,
  debit,
  credit,
  amountTxn,
});
const journal = {
  journalType: 'GENERAL',
  postingDate: '2026-03-31',
  currency: 'XAF',
  exchangeRate: '1',
  lines: [line('1000', '0', '1000'), line('0', '1000', '-1000')],
};

describe('the books (ADR 0105)', () => {
  it('are all under one prefix, which needs a business', () => {
    for (const route of Object.values(CORE_LEDGER_ROUTES)) {
      expect(`${route}/`.startsWith(`${LEDGER_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: LEDGER_PREFIX,
      kind: 'business',
    });
  });

  it('take a journal with amounts as text and dates as days', () => {
    expect(postJournalRequest.parse(journal)).toEqual(journal);
    const [first, second] = journal.lines;
    for (const wrong of [
      { ...journal, postingDate: '2026-02-30' },
      { ...journal, postingDate: '2026-03-31T00:00:00Z' },
      { ...journal, exchangeRate: 1 },
      { ...journal, lines: [first] },
      { ...journal, lines: [{ ...first, debit: 1000 }, second] },
      { ...journal, lines: [{ ...first, debit: '1e3' }, second] },
      { ...journal, lines: [{ ...first, debit: '1,000' }, second] },
    ]) {
      expect(postJournalRequest.safeParse(wrong).success).toBe(false);
    }
  });

  it('leave the id and the number of a journal to core', () => {
    for (const given of [
      { requestId: 'sales:invoice:1:issued' },
      { source: { eventId: 'sales:invoice:1:issued' } },
      { number: 'GENERAL-000001' },
    ]) {
      expect(
        postJournalRequest.safeParse({ ...journal, ...given }).success,
      ).toBe(false);
    }
  });

  it('reopen a period to everyone or to accountants, and to nothing else', () => {
    expect(reopenPeriodRequest.safeParse({ to: 'SOFT_CLOSED' }).success).toBe(
      true,
    );
    expect(reopenPeriodRequest.safeParse({ to: 'CLOSED' }).success).toBe(false);
    expect(reopenPeriodRequest.safeParse({}).success).toBe(false);
  });

  it('take opening balances that say where a difference goes, and what they replace', () => {
    const held = { accountId: ID, branchId: ID, debit: '500', credit: '0' };
    const body = {
      asOf: '2026-01-01',
      lines: [held],
      difference: null,
      replaces: null,
    };
    expect(postOpeningBalancesRequest.parse(body)).toEqual(body);
    for (const field of ['difference', 'replaces']) {
      const without = { ...body, [field]: undefined };
      expect(postOpeningBalancesRequest.safeParse(without).success).toBe(false);
    }
  });

  it('take the starting money, in two lists, and what it replaces', () => {
    const body = {
      date: '2026-03-10',
      capital: [{ accountId: ID, branchId: ID, amount: '1000' }],
      costs: [{ accountId: ID, branchId: ID, amount: '150', memo: 'Fees' }],
      replaces: null,
    };
    expect(postStartingMoneyRequest.parse(body)).toEqual(body);
    for (const field of ['date', 'capital', 'costs', 'replaces']) {
      const without = { ...body, [field]: undefined };
      expect(postStartingMoneyRequest.safeParse(without).success).toBe(false);
    }
    // A number is never money.
    expect(
      postStartingMoneyRequest.safeParse({
        ...body,
        capital: [{ accountId: ID, branchId: ID, amount: 1000 }],
      }).success,
    ).toBe(false);
  });
});
