import { LEDGER_PREFIX, listJournalsQuery } from './ledger';
import {
  CORE_REPORT_ROUTES,
  accountStatementQuery,
  balanceSheetQuery,
  generalLedgerQuery,
  periodReportQuery,
} from './reports';

const ID = '018f0000-0000-7000-8000-00000000cc01';
const march = { from: '2026-03-01', to: '2026-03-31' };

describe('the reports (ADR 0106)', () => {
  it('are under the prefix of the books', () => {
    for (const route of Object.values(CORE_REPORT_ROUTES)) {
      expect(route.startsWith(`${LEDGER_PREFIX}/reports/`)).toBe(true);
    }
  });

  it('take days, and nothing they do not know', () => {
    expect(periodReportQuery.parse(march)).toEqual(march);
    expect(
      periodReportQuery.safeParse({ ...march, to: '2026-03-32' }).success,
    ).toBe(false);
    expect(
      periodReportQuery.safeParse({ ...march, basis: 'cash' }).success,
    ).toBe(false);
    expect(balanceSheetQuery.safeParse(march).success).toBe(false);
    expect(accountStatementQuery.safeParse(march).success).toBe(false);
    expect(
      accountStatementQuery.safeParse({ ...march, accountId: ID }).success,
    ).toBe(true);
  });

  it('give every line for a year at most', () => {
    for (const [to, allowed] of [
      ['2026-12-31', true],
      ['2027-01-01', true],
      ['2027-01-02', false],
    ] as const) {
      const query = { from: '2026-01-01', to };
      expect(generalLedgerQuery.safeParse(query).success).toBe(allowed);
      expect(
        accountStatementQuery.safeParse({ ...query, accountId: ID }).success,
      ).toBe(allowed);
      expect(periodReportQuery.safeParse(query).success).toBe(true);
    }
  });
});

describe('the list of journals (ADR 0106)', () => {
  it('reads its limit from text, with one when none is given', () => {
    expect(listJournalsQuery.parse(march).limit).toBe(50);
    expect(listJournalsQuery.parse({ ...march, limit: '100' }).limit).toBe(100);
    for (const limit of ['0', '101', '1.5', 'all']) {
      expect(listJournalsQuery.safeParse({ ...march, limit }).success).toBe(
        false,
      );
    }
  });

  it('refuses dates the wrong way round and a place it did not give', () => {
    expect(
      listJournalsQuery.safeParse({ from: march.to, to: march.from }).success,
    ).toBe(false);
    expect(
      listJournalsQuery.safeParse({ ...march, after: `2026-03-31_${ID}` })
        .success,
    ).toBe(true);
    for (const after of [ID, '2026-03-31', `2026-03-31_${ID}x`, '']) {
      expect(listJournalsQuery.safeParse({ ...march, after }).success).toBe(
        false,
      );
    }
  });
});
