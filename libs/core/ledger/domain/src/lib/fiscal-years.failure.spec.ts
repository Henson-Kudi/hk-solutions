import { sequentialIds } from '@hk/platform/test-kit';
import {
  planFiscalYear,
  planMissingFiscalYears,
  type FiscalYear,
} from './periods';

/**
 * ⚑ The ledger: fiscal years opened when a posting first needs them
 * (ADR 0053). These tests were written before the code, against the
 * contract on `planMissingFiscalYears`. Each is marked `it.failing` until
 * the implementation PR, which turns it into `it` and changes nothing
 * else here.
 *
 * The rule, as Henson decided it: forwards only, never the first year, and
 * no further than the fiscal year after today's.
 */

const year = (startDate: string, endDate: string, n = 1): FiscalYear => ({
  id: `year-${n}`,
  startDate,
  endDate,
});

/** A business whose books are the calendar year 2026. */
const Y2026 = [year('2026-01-01', '2026-12-31')];

const plan = (
  existing: readonly FiscalYear[],
  date: unknown,
  today: unknown,
  newId: () => string = sequentialIds(0x7),
) => planMissingFiscalYears(existing, { date, today, newId });

/** The years a plan opens, as "start to end". */
const spans = (opened: ReturnType<typeof plan>): string[] =>
  opened.map(
    ({ fiscalYear }) => `${fiscalYear.startDate} to ${fiscalYear.endDate}`,
  );

describe('a posting dated in the year after the last one', () => {
  it.failing('opens that year: twelve monthly periods, all open', () => {
    const opened = plan(Y2026, '2027-01-02', '2026-12-20');
    expect(opened).toHaveLength(1);
    const [{ fiscalYear, periods }] = opened as [(typeof opened)[number]];
    expect(fiscalYear).toEqual({
      id: '00000007-0000-7000-8000-000000000001',
      startDate: '2027-01-01',
      endDate: '2027-12-31',
    });
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({
      id: '00000007-0000-7000-8000-000000000002',
      fiscalYearId: fiscalYear.id,
      index: 1,
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      status: 'OPEN',
    });
    expect(periods[1]).toMatchObject({
      index: 2,
      startDate: '2027-02-01',
      endDate: '2027-02-28',
    });
    expect(periods[11]).toMatchObject({
      id: '00000007-0000-7000-8000-00000000000d',
      index: 12,
      startDate: '2027-12-01',
      endDate: '2027-12-31',
      status: 'OPEN',
    });
    expect(new Set(periods.map((period) => period.status))).toEqual(
      new Set(['OPEN']),
    );
  });

  it.failing('is exactly the year that adding it by hand would give', () => {
    const byHand = planFiscalYear(Y2026, {
      startDate: '2027-01-01',
      newId: sequentialIds(0x7),
    });
    if (!byHand.ok) throw byHand.error;
    expect(plan(Y2026, '2027-06-15', '2027-06-15')).toEqual([byHand.value]);
  });

  it.failing('opens it on its first day and on its last', () => {
    expect(spans(plan(Y2026, '2027-01-01', '2026-06-01'))).toEqual([
      '2027-01-01 to 2027-12-31',
    ]);
    expect(spans(plan(Y2026, '2027-12-31', '2026-06-01'))).toEqual([
      '2027-01-01 to 2027-12-31',
    ]);
  });
});

describe('a date that already has a period', () => {
  it.failing('opens nothing', () => {
    expect(plan(Y2026, '2026-01-01', '2026-06-01')).toEqual([]);
    expect(plan(Y2026, '2026-12-31', '2026-06-01')).toEqual([]);
  });
});

describe('no further than the fiscal year after today’s', () => {
  it.failing(
    'refuses the year after that: a mistyped year opens nothing',
    () => {
      // Today is in 2026: 2027 may be opened, 2028 may not.
      expect(plan(Y2026, '2028-01-01', '2026-12-31')).toEqual([]);
      expect(plan(Y2026, '2062-03-15', '2026-03-15')).toEqual([]);
    },
  );

  it.failing('moves on with today', () => {
    // On the first day of 2027, 2028 comes within reach.
    expect(spans(plan(Y2026, '2028-01-01', '2027-01-01'))).toEqual([
      '2027-01-01 to 2027-12-31',
      '2028-01-01 to 2028-12-31',
    ]);
    expect(plan(Y2026, '2029-01-01', '2027-01-01')).toEqual([]);
  });

  it.failing(
    'counts the years on from the last one, whatever month they start in',
    () => {
      // July to June. Today, 30 June 2027, is the last day of the only year.
      const july = [year('2026-07-01', '2027-06-30')];
      expect(spans(plan(july, '2027-07-01', '2027-06-30'))).toEqual([
        '2027-07-01 to 2028-06-30',
      ]);
      expect(spans(plan(july, '2028-06-30', '2027-06-30'))).toEqual([
        '2027-07-01 to 2028-06-30',
      ]);
      expect(plan(july, '2028-07-01', '2027-06-30')).toEqual([]);
      // A day later, today is in the second year: the third is within reach.
      expect(spans(plan(july, '2028-07-01', '2027-07-01'))).toEqual([
        '2027-07-01 to 2028-06-30',
        '2028-07-01 to 2029-06-30',
      ]);
    },
  );

  it.failing(
    'takes the first year as today’s when today is before the books began',
    () => {
      expect(spans(plan(Y2026, '2027-03-01', '2025-06-01'))).toEqual([
        '2027-01-01 to 2027-12-31',
      ]);
      expect(plan(Y2026, '2028-01-01', '2025-06-01')).toEqual([]);
    },
  );
});

describe('a business that posted nothing for years', () => {
  it.failing('opens every year in between, oldest first, with no gap', () => {
    // The last year is 2026, and today is in 2029.
    const opened = plan(Y2026, '2029-03-10', '2029-03-10');
    expect(spans(opened)).toEqual([
      '2027-01-01 to 2027-12-31',
      '2028-01-01 to 2028-12-31',
      '2029-01-01 to 2029-12-31',
    ]);
    // 2028 is a leap year.
    expect(opened[1]?.periods[1]).toMatchObject({
      startDate: '2028-02-01',
      endDate: '2028-02-29',
    });
    // Ids in order: a year, its twelve periods, the next year.
    expect(opened.map(({ fiscalYear }) => fiscalYear.id)).toEqual([
      '00000007-0000-7000-8000-000000000001',
      '00000007-0000-7000-8000-00000000000e',
      '00000007-0000-7000-8000-00000000001b',
    ]);
    expect(
      opened.every(({ fiscalYear, periods }) =>
        periods.every((period) => period.fiscalYearId === fiscalYear.id),
      ),
    ).toBe(true);
  });

  it.failing('opens up to the year after today’s, and stops there', () => {
    expect(spans(plan(Y2026, '2030-12-31', '2029-03-10'))).toHaveLength(4);
    expect(plan(Y2026, '2031-01-01', '2029-03-10')).toEqual([]);
  });

  it.failing('opens only the years up to the date, not up to today', () => {
    expect(spans(plan(Y2026, '2027-05-05', '2029-03-10'))).toEqual([
      '2027-01-01 to 2027-12-31',
    ]);
  });
});

describe('several years on the books', () => {
  it.failing(
    'follows the last of them, in whatever order they are given',
    () => {
      const years = [
        year('2027-01-01', '2027-12-31', 2),
        year('2025-01-01', '2025-12-31', 0),
        year('2026-01-01', '2026-12-31', 1),
      ];
      expect(spans(plan(years, '2028-04-01', '2027-11-30'))).toEqual([
        '2028-01-01 to 2028-12-31',
      ]);
      expect(plan(years, '2026-04-01', '2027-11-30')).toEqual([]);
    },
  );
});

describe('years opened by hand, ahead of today', () => {
  it.failing('are not added to: today’s year sets the limit', () => {
    const years = [
      year('2025-01-01', '2025-12-31', 0),
      year('2026-01-01', '2026-12-31', 1),
      year('2027-01-01', '2027-12-31', 2),
    ];
    // Today is in 2026, so 2027 is the furthest, and it is there already.
    expect(plan(years, '2028-04-01', '2026-11-30')).toEqual([]);
    expect(plan(years, '2028-04-01', '2025-03-01')).toEqual([]);
    // Once today is in 2027, 2028 follows.
    expect(spans(plan(years, '2028-04-01', '2027-01-01'))).toEqual([
      '2028-01-01 to 2028-12-31',
    ]);
  });
});

describe('what is never opened by a posting', () => {
  it.failing('the first year: that is the business’s to choose', () => {
    expect(plan([], '2026-03-15', '2026-03-15')).toEqual([]);
  });

  it.failing('a year before the books began', () => {
    expect(plan(Y2026, '2025-12-31', '2026-03-15')).toEqual([]);
    expect(plan(Y2026, '2025-06-30', '2025-06-30')).toEqual([]);
  });

  it.failing.each([
    ['a date that is not one', '2027-02-30', '2026-12-20'],
    ['a date that is not text', 20270102, '2026-12-20'],
    ['no date', undefined, '2026-12-20'],
    ['a today that is not a date', '2027-01-02', 'tomorrow'],
    ['no today', '2027-01-02', undefined],
  ])('%s: the posting is judged as before', (_what, date, today) => {
    expect(plan(Y2026, date, today)).toEqual([]);
  });
});
