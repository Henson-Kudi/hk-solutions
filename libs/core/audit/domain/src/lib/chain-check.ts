import type { AuditScope } from './audit-event';
import type { ChainBreak } from './chain';

/**
 * Checking every audit chain, and keeping its head where a database
 * administrator cannot write (ADR 0075, closing the gap ADR 0013 left).
 *
 * The chain alone shows an edit, a removal or an insertion. It cannot show
 * that its end was cut off, or that it was rebuilt from some point with
 * fresh hashes. A head saved elsewhere, and compared on the next check,
 * shows both.
 */
export const CHAIN_CHECK_RULES = {
  /** One check a day, from each chain's last saved head. */
  intervalSeconds: 24 * 60 * 60,
  /**
   * Each chain is also read again from its first event about once in this
   * many days, on a day chosen by its id, so the work is spread evenly. That
   * finds an old event whose content was edited and its hash left alone.
   */
  fullRereadDays: 30,
  /**
   * How long each saved head is locked, in compliance mode. The longest rule
   * among the first countries: OHADA's Uniform Act on accounting (2017),
   * article 24, keeps books and supporting documents for ten years.
   */
  lockYears: 10,
} as const;

export const AUDIT_CHECK_ERRORS = {
  /** The place heads are saved in does not keep them write-once. */
  HEADS_NOT_WRITE_ONCE: 'AUDIT_HEADS_NOT_WRITE_ONCE',
} as const;

/** A chain's head, as saved outside the database. */
export interface SavedHead {
  /** The chain: a business's, or an account's (accountAuditScope). */
  readonly scope: AuditScope;
  readonly sequence: number;
  readonly hash: string;
  /** When the check that saved it ran. */
  readonly savedAt: string;
}

/**
 * What a check found wrong with a chain:
 * - a ChainBreak: an event edited, removed, inserted or moved, or an event
 *   of another chain ('scope'); 'head' when the chain no longer passes
 *   through its saved head, because its end was cut off or it was rebuilt;
 * - 'missing': a head was saved, and the chain now has no events at all.
 */
export type ChainProblemReason = ChainBreak | 'missing';

export interface ChainProblem {
  readonly scope: AuditScope;
  readonly reason: ChainProblemReason;
  /** The sequence of the first event that fails, or of the saved head. */
  readonly brokenAt: number;
}

/**
 * Whether the chain is read again from its first event on the day `at`
 * falls in (UTC). Over any `fullRereadDays` days in a row, each chain has
 * exactly one such day, and which one depends only on its id.
 */
export const isFullRereadDay = (scope: AuditScope, at: Date): boolean => {
  // Days since 1970-01-01 (UTC), and a slot from the id's last 32 bits,
  // which are random in a UUID v7.
  const day = Math.floor(
    at.getTime() / (CHAIN_CHECK_RULES.intervalSeconds * 1000),
  );
  const slot =
    Number.parseInt(scope.businessId.replace(/-/g, '').slice(-8), 16) %
    CHAIN_CHECK_RULES.fullRereadDays;
  return day % CHAIN_CHECK_RULES.fullRereadDays === slot;
};
