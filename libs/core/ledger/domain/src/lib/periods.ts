import {
  DomainError,
  addDays,
  addMonths,
  err,
  localDateParts,
  ok,
  parseLocalDate,
  type LocalDate,
  type Result,
  type DomainErrorKind,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';

/**
 * Fiscal years and their monthly periods.
 *
 * A journal is posted into the period that holds its posting date. A period
 * is OPEN, SOFT_CLOSED (being closed: only an accountant may still post) or
 * CLOSED. A business also has a lock date: nothing is posted on or before
 * it, whatever the period says.
 */

export const PERIOD_STATUSES = ['OPEN', 'SOFT_CLOSED', 'CLOSED'] as const;
export type PeriodStatus = (typeof PERIOD_STATUSES)[number];

export interface FiscalYear {
  id: string;
  /** "2026-01-01". Always the first day of a month. */
  startDate: string;
  /** The last day of the twelfth month. */
  endDate: string;
}

export interface Period {
  id: string;
  fiscalYearId: string;
  /** 1 to 12, within its fiscal year. */
  index: number;
  startDate: string;
  endDate: string;
  status: PeriodStatus;
}

const failure = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
  kind: DomainErrorKind = 'validation',
): DomainError => new DomainError(code, message, { kind, details });

/** The period that holds a date, or undefined. Dates compare as text. */
export const periodFor = (
  periods: readonly Period[],
  date: string,
): Period | undefined =>
  periods.find((period) => period.startDate <= date && date <= period.endDate);

/**
 * Plans a fiscal year: twelve monthly periods, all open, starting on the
 * first day of a month. Years follow one another with no gap and no
 * overlap, so every date has at most one period.
 */
export const planFiscalYear = (
  existing: readonly FiscalYear[],
  input: { startDate: unknown; newId: () => string },
): Result<{ fiscalYear: FiscalYear; periods: Period[] }> => {
  const invalid = (reason: string) =>
    err(
      failure(
        LEDGER_ERRORS.FISCAL_YEAR_INVALID,
        'A fiscal year starts on the first day of a month, right after the year before it.',
        { reason },
      ),
    );
  const start =
    typeof input.startDate === 'string'
      ? parseLocalDate(input.startDate)
      : null;
  if (!start || !start.ok) return invalid('date_invalid');
  if (localDateParts(start.value).day !== 1) return invalid('not_month_start');

  const end = addDays(addMonths(start.value, 12), -1);
  if (
    existing.some(
      (year) => year.startDate <= end && start.value <= year.endDate,
    )
  ) {
    return invalid('overlap');
  }
  if (existing.length > 0) {
    const first = existing.reduce((a, b) =>
      a.startDate < b.startDate ? a : b,
    );
    const last = existing.reduce((a, b) => (a.endDate > b.endDate ? a : b));
    const follows = addDays(last.endDate as LocalDate, 1) === start.value;
    const precedes = addDays(end, 1) === first.startDate;
    if (!follows && !precedes) return invalid('gap');
  }

  const fiscalYear: FiscalYear = {
    id: input.newId(),
    startDate: start.value,
    endDate: end,
  };
  const periods: Period[] = [];
  for (let month = 0; month < 12; month += 1) {
    const startDate = addMonths(start.value, month);
    periods.push({
      id: input.newId(),
      fiscalYearId: fiscalYear.id,
      index: month + 1,
      startDate,
      endDate: addDays(addMonths(startDate, 1), -1),
      status: 'OPEN',
    });
  }
  return ok({ fiscalYear, periods });
};

/**
 * The fiscal years to open so that a posting dated `date` has a period
 * (ADR 0053): none, one, or several that follow one another.
 *
 * Years follow one another with no gap, each twelve months from where the
 * last ended, so the next year asks nobody anything: it is opened when a
 * posting first needs it.
 *
 * - Only forwards. With no fiscal year at all, nothing is opened: the
 *   first is the business's to choose. A date before the first year opens
 *   nothing either: a year before the books began changes what their
 *   opening balances mean.
 * - Up to the fiscal year after the one that holds `today`, and no
 *   further (decided by Henson). The years are counted on from the last
 *   one; when `today` is before the first year, the first counts as
 *   today's. A date beyond that opens nothing, so a mistyped year is
 *   refused as it always was.
 * - Every year missing between the last and the one that holds `date` is
 *   opened, oldest first, so that there is never a gap.
 * - Each is what `planFiscalYear` plans: twelve monthly periods, all open.
 *   Ids are taken from `newId` in that order: a year, its periods, the
 *   next year.
 * - A `date` or `today` that is not a date opens nothing: the posting is
 *   judged, and refused, as before.
 */
export const planMissingFiscalYears = (
  existing: readonly FiscalYear[],
  input: { date: unknown; today: unknown; newId: () => string },
): { fiscalYear: FiscalYear; periods: Period[] }[] => {
  const date =
    typeof input.date === 'string' ? parseLocalDate(input.date) : null;
  const today =
    typeof input.today === 'string' ? parseLocalDate(input.today) : null;
  if (!date || !date.ok || !today || !today.ok) return [];
  const sorted = [...existing].sort((a, b) =>
    a.startDate < b.startDate ? -1 : 1,
  );
  const last = sorted[sorted.length - 1];
  if (!last || date.value <= last.endDate) return [];

  // The years counted on from the last one: the first of them is year 1.
  const startOf = (n: number): LocalDate =>
    addMonths(addDays(last.endDate as LocalDate, 1), 12 * (n - 1));
  const endOf = (n: number): LocalDate => addDays(startOf(n + 1), -1);

  // Which year holds today, counted the same way: 0 is the last on the
  // books, less is an earlier one. Before the books began, the first.
  const held = sorted.findIndex((year) => today.value <= year.endDate);
  let todays = held === -1 ? 1 : held - (sorted.length - 1);
  if (held === -1) {
    while (today.value > endOf(todays)) todays += 1;
  }
  // No further than the year after today's.
  const furthest = todays + 1;

  const opened: { fiscalYear: FiscalYear; periods: Period[] }[] = [];
  const years = [...existing];
  for (let n = 1; n <= furthest; n += 1) {
    const plan = planFiscalYear(years, {
      startDate: startOf(n),
      newId: input.newId,
    });
    if (!plan.ok) return [];
    opened.push(plan.value);
    years.push(plan.value.fiscalYear);
    if (date.value <= plan.value.fiscalYear.endDate) return opened;
  }
  // The date is beyond the furthest year: nothing is opened.
  return [];
};

/**
 * Plans a change of a period's status.
 *
 * Periods are closed in order: one is closed only when every period before
 * it is. And reopened in the opposite order: a closed period is reopened
 * only when no later one is closed. So the closed periods are always the
 * first ones, with no open period hidden among them.
 */
export const planPeriodStatus = (
  periods: readonly Period[],
  periodId: string,
  to: unknown,
): Result<Period> => {
  const invalid = (reason: string) =>
    err(
      failure(
        LEDGER_ERRORS.PERIOD_CHANGE_INVALID,
        'The period cannot change this way.',
        { reason },
        // A status that exists, on a calendar that does not allow it.
        reason === 'status_unknown' ? 'validation' : 'conflict',
      ),
    );
  const period = periods.find((item) => item.id === periodId);
  if (!period) {
    return err(
      failure(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
        'The period was not found.',
        undefined,
        'not-found',
      ),
    );
  }
  if (!PERIOD_STATUSES.includes(to as PeriodStatus)) {
    return invalid('status_unknown');
  }
  const status = to as PeriodStatus;
  if (status === period.status) return ok(period);

  if (status === 'CLOSED') {
    const earlierOpen = periods.some(
      (item) => item.endDate < period.startDate && item.status !== 'CLOSED',
    );
    if (earlierOpen) return invalid('earlier_period_open');
  }
  if (period.status === 'CLOSED') {
    const laterClosed = periods.some(
      (item) => item.startDate > period.endDate && item.status === 'CLOSED',
    );
    if (laterClosed) return invalid('later_period_closed');
  }
  return ok({ ...period, status });
};

/** Why a date cannot be posted to, or null when it can. */
export type DateBlock =
  'period_missing' | 'period_closed' | 'period_soft_closed' | 'date_locked';

export interface PostingDates {
  periods: readonly Period[];
  /** Nothing is posted on or before this date. Null when there is none. */
  lockDate: string | null;
  /** True for an accountant posting by hand: a soft-closed period takes it. */
  mayPostToSoftClosed: boolean;
}

/**
 * Whether a journal can be posted on a date, and into which period. The
 * lock date is looked at first: it holds whatever the period says.
 */
export const judgePostingDate = (
  date: string,
  dates: PostingDates,
):
  | { period: Period; block: null }
  | { period: Period | null; block: DateBlock } => {
  const period = periodFor(dates.periods, date);
  if (!period) return { period: null, block: 'period_missing' };
  if (dates.lockDate !== null && date <= dates.lockDate) {
    return { period, block: 'date_locked' };
  }
  if (period.status === 'CLOSED') return { period, block: 'period_closed' };
  if (period.status === 'SOFT_CLOSED' && !dates.mayPostToSoftClosed) {
    return { period, block: 'period_soft_closed' };
  }
  return { period, block: null };
};

/**
 * The first date, on or after the one given, that can be posted to: for a
 * business that has chosen to move postings out of closed periods instead
 * of refusing them. Null when there is none. A date with no period at all
 * is never moved: its fiscal year has to be opened.
 */
export const firstOpenDate = (
  date: string,
  dates: PostingDates,
): { date: string; period: Period } | null => {
  if (!periodFor(dates.periods, date)) return null;
  const sorted = [...dates.periods].sort((a, b) =>
    a.startDate < b.startDate ? -1 : 1,
  );
  for (const period of sorted) {
    let candidate = period.startDate > date ? period.startDate : date;
    if (dates.lockDate !== null && candidate <= dates.lockDate) {
      candidate = addDays(dates.lockDate as LocalDate, 1);
    }
    if (candidate > period.endDate) continue;
    if (judgePostingDate(candidate, dates).block === null) {
      return { date: candidate, period };
    }
  }
  return null;
};
