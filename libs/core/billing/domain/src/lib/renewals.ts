import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import type { ChargeKind } from './charges';
import type { Period } from './subscriptions';

/**
 * What HK's scheduler does for a business, and when it looks again
 * (ADR 0077). ⚑ Money path: this decides when a renewal charge is issued.
 *
 * The rules are fixed, with their tests, before the code: see
 * renewals.failure.spec.ts.
 *
 * The scheduler issues one thing on its own: the renewal of a paid
 * period, once its lead days have begun. A restart after the grace, and
 * the first charge of a trial, are the owner's to ask for.
 *
 * It expires an open charge only a margin after the charge's own expiry
 * (decided by Henson): a payment received in time, whose confirmation
 * comes late, still pays it. Nothing waits on that: access comes from the
 * paid period and its grace (ADR 0045), and a charge past its expiry
 * cannot be paid by money received after it (ADR 0048).
 */

export const RENEWAL_ERRORS = {
  FIELD_INVALID: 'BILLING_FIELD_INVALID',
  /** Placeholder until the implementation (tests first, ADR 0077). */
  NOT_IMPLEMENTED: 'BILLING_RENEWALS_NOT_IMPLEMENTED',
} as const;

/** A business's subscription as the scheduler sees it. */
export interface RenewalFacts {
  /** The period it paid for last; null while it never paid. */
  period: Period | null;
  cancelled: boolean;
  /** Its open charges: the one for a period, and the one for an addition. */
  openCharges: readonly { id: string; kind: ChargeKind; expiresAt: string }[];
  now: string;
  policy: {
    /** Days of full use after a period ends (ADR 0045). */
    graceDays: number;
    /** Days before a period ends that its renewal charge is issued. */
    renewalLeadDays: number;
    /** Hours after a charge's expiry that the scheduler waits before it expires it. */
    expiryMarginHours: number;
  };
}

export interface RenewalCheck {
  /** The open charges to expire now: their expiry and the margin after it have passed. */
  expire: readonly string[];
  /**
   * Whether the renewal charge is to be issued now: the period is paid,
   * the subscription is not cancelled, the lead days have begun, the grace
   * has not ended, and no charge for a period is open but those expired
   * now.
   */
  issueRenewal: boolean;
  /**
   * When the business is next to be looked at, once this is done: the
   * earliest of the margin's end for each charge left open, and the next
   * renewal's issue time. `now` when the renewal is to be issued now. Null
   * when nothing is coming: the business is looked at again only when
   * something changes.
   */
  nextAt: string | null;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const invalid = <T>(field: string): Result<T> =>
  err(
    new DomainError(RENEWAL_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      kind: 'validation',
      details: { field, reason: 'invalid' },
    }),
  );

const timeOf = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

const isWhole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/**
 * What the scheduler does for a business now, and when it looks again.
 * Refused with BILLING_FIELD_INVALID, naming the field, when an instant is
 * not one, or the days or hours are not whole numbers from 0.
 */
export const nextRenewalCheck = (facts: RenewalFacts): Result<RenewalCheck> => {
  const now = timeOf(facts.now);
  if (now === null) return invalid('now');
  const { policy } = facts;
  for (const field of [
    'graceDays',
    'renewalLeadDays',
    'expiryMarginHours',
  ] as const) {
    if (!isWhole(policy[field])) return invalid(field);
  }
  const end = facts.period ? timeOf(facts.period.endsAt) : null;
  if (facts.period && end === null) return invalid('period');
  const margin = policy.expiryMarginHours * HOUR_MS;
  const open: { id: string; kind: string; until: number }[] = [];
  for (const charge of facts.openCharges) {
    const expires = timeOf(charge.expiresAt);
    if (expires === null) return invalid('openCharges');
    open.push({ id: charge.id, kind: charge.kind, until: expires + margin });
  }
  const expire = open.filter((charge) => now >= charge.until);
  const left = open.filter((charge) => now < charge.until);
  const times = left.map((charge) => charge.until);
  let issueRenewal = false;
  const periodChargeOpen = left.some((charge) => charge.kind !== 'addition');
  if (end !== null && !facts.cancelled && !periodChargeOpen) {
    const issueAt = end - policy.renewalLeadDays * DAY_MS;
    const graceEnds = end + policy.graceDays * DAY_MS;
    if (now < issueAt) times.push(issueAt);
    else if (now < graceEnds) issueRenewal = true;
  }
  if (issueRenewal) times.push(now);
  const next = times.length > 0 ? Math.min(...times) : null;
  return ok({
    expire: expire.map((charge) => charge.id),
    issueRenewal,
    nextAt: next === null ? null : new Date(next).toISOString(),
  });
};
