import type { Result } from '@hk/platform/universal';
import { notImplemented } from './not-implemented';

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

/** The period that holds a date, or undefined. Dates compare as text. */
export const periodFor: (
  periods: readonly Period[],
  date: string,
) => Period | undefined = () => notImplemented();

/**
 * Plans a fiscal year: twelve monthly periods, all open, starting on the
 * first day of a month. Years follow one another with no gap and no
 * overlap, so every date has at most one period.
 */
export const planFiscalYear: (
  existing: readonly FiscalYear[],
  input: { startDate: unknown; newId: () => string },
) => Result<{ fiscalYear: FiscalYear; periods: Period[] }> = () =>
  notImplemented();

/**
 * Plans a change of a period's status.
 *
 * Periods are closed in order: one is closed only when every period before
 * it is. And reopened in the opposite order: a closed period is reopened
 * only when no later one is closed. So the closed periods are always the
 * first ones, with no open period hidden among them.
 */
export const planPeriodStatus: (
  periods: readonly Period[],
  periodId: string,
  to: unknown,
) => Result<Period> = () => notImplemented();

/** Why a date cannot be posted to, or null when it can. */
export type DateBlock =
  | 'period_missing'
  | 'period_closed'
  | 'period_soft_closed'
  | 'date_locked';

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
export const judgePostingDate: (
  date: string,
  dates: PostingDates,
) =>
  | { period: Period; block: null }
  | { period: Period | null; block: DateBlock } = () => notImplemented();

/**
 * The first date, on or after the one given, that can be posted to: for a
 * business that has chosen to move postings out of closed periods instead
 * of refusing them. Null when there is none. A date with no period at all
 * is never moved: its fiscal year has to be opened.
 */
export const firstOpenDate: (
  date: string,
  dates: PostingDates,
) => { date: string; period: Period } | null = () => notImplemented();
