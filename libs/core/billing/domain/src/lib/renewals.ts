import { DomainError, type Result } from '@hk/platform/universal';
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

const notImplemented = (): never => {
  throw new DomainError(
    RENEWAL_ERRORS.NOT_IMPLEMENTED,
    'Renewals are not built yet.',
    { kind: 'invariant' },
  );
};

/**
 * What the scheduler does for a business now, and when it looks again.
 * Refused with BILLING_FIELD_INVALID, naming the field, when an instant is
 * not one, or the days or hours are not whole numbers from 0.
 */
export const nextRenewalCheck = (_facts: RenewalFacts): Result<RenewalCheck> =>
  notImplemented();
