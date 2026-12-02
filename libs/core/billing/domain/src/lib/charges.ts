import { DomainError, err, type Result } from '@hk/platform/universal';

/**
 * What a business owes, and what a payment settles (ADR 0048).
 * ⚑ Money path.
 *
 * THIS FILE IS THE CONTRACT ONLY. Every function answers
 * BILLING_NOT_IMPLEMENTED until the implementation PR, which makes the
 * tests in charges.failure.spec.ts and charges.property.spec.ts pass
 * without changing them.
 *
 * A CHARGE is a fixed amount for a named thing: a first period, a
 * renewal, a restart, or something added mid-period. It is issued first,
 * and paid as issued (decided by Henson): what changes afterwards is
 * charged separately. A payment settles a charge only when it is the exact
 * amount due, received while the charge is open. Anything else received
 * is kept as CREDIT on the business's account: never lost, and never
 * applied to other terms on its own.
 *
 * These functions are pure. Taking the money is core/payments; storing
 * charges and credit, and extending access, are the use cases'.
 *
 * Every amount is a decimal string in the currency's minor units. Every
 * instant is ISO 8601.
 */

export const CHARGE_ERRORS = {
  NOT_IMPLEMENTED: 'BILLING_NOT_IMPLEMENTED',
  FIELD_INVALID: 'BILLING_FIELD_INVALID',
  /** The charge is paid, expired or cancelled: it cannot be cancelled. */
  CHARGE_NOT_OPEN: 'BILLING_CHARGE_NOT_OPEN',
} as const;

export const CHARGE_KINDS = [
  'first',
  'renewal',
  'restart',
  'addition',
] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];

export type ChargeStatus = 'OPEN' | 'PAID' | 'EXPIRED' | 'CANCELLED';

/**
 * Who starts the payment (decided by Henson): `manual` for mobile money,
 * which the customer approves on their phone; `automatic` for a saved
 * card, which HK charges on the day.
 */
export type Collection = 'manual' | 'automatic';

export interface Charge {
  id: string;
  kind: ChargeKind;
  currency: string;
  /** What it is for costs. */
  amount: string;
  /** Credit used towards it when it was issued. */
  creditApplied: string;
  /** What must be paid: amount less the credit applied. Never negative. */
  due: string;
  status: ChargeStatus;
  collection: Collection;
  issuedAt: string;
  /** From this instant it can no longer be paid. */
  expiresAt: string;
  /** When the money was received; the issue time when credit covered it all. */
  paidAt: string | null;
}

/** HK's settings for charges. */
export interface ChargePolicy {
  /** Days of full use after a period ends (ADR 0045). */
  graceDays: number;
  /** Days before a period ends that its renewal charge is issued. */
  renewalLeadDays: number;
  /** Days a first or restart charge stays open. */
  chargeValidDays: number;
}

const notImplemented = <T>(): Result<T> =>
  err(
    new DomainError(CHARGE_ERRORS.NOT_IMPLEMENTED, 'Not built yet.', {
      kind: 'invariant',
    }),
  );

/**
 * When the renewal charge of a period is issued: `renewalLeadDays` before
 * the period ends. Refused when the end is not an instant or the days are
 * not a whole number from 0.
 */
export const renewalIssueAt: (input: {
  periodEndsAt: string;
  renewalLeadDays: number;
}) => Result<string> = () => notImplemented();

/**
 * Until when a charge can be paid.
 *
 * - `renewal`: until the grace ends, `previousEndsAt` plus the grace days.
 *   After that a payment would be a restart, at other terms (ADR 0047).
 * - `addition`: until the period it adds to ends, `periodEndsAt`.
 * - `first` and `restart`: `chargeValidDays` after it is issued.
 * - Refused when an instant needed is missing or not one, the kind is not
 *   one, a number of days is not a whole number from 0, or the charge
 *   would expire at or before it is issued.
 */
export const chargeExpiryOf: (input: {
  kind: ChargeKind;
  issuedAt: string;
  /** For a renewal: when the period being renewed ends. */
  previousEndsAt: string | null;
  /** For an addition: when the period it adds to ends. */
  periodEndsAt: string | null;
  policy: ChargePolicy;
}) => Result<string> = () => notImplemented();

/** A charge as issued, and the credit the business has left. */
export interface IssuedCharge {
  charge: Charge;
  creditLeft: string;
}

/**
 * Issues a charge, using the business's credit first.
 *
 * - Credit is applied up to the amount: `due` is what remains.
 * - When credit covers it all, the charge is PAID at once, at `issuedAt`,
 *   with nothing due.
 * - A charge of zero is PAID at once too: there is nothing to collect.
 * - Refused when the amount or the credit is not in the currency's minor
 *   units or is negative, the currency is not a three-letter code, the
 *   kind or the collection is not one, an instant is not one, or
 *   `expiresAt` is not after `issuedAt`.
 */
export const issueCharge: (input: {
  id: string;
  kind: ChargeKind;
  currency: string;
  amount: string;
  credit: string;
  collection: Collection;
  issuedAt: string;
  expiresAt: string;
}) => Result<IssuedCharge> = () => notImplemented();

/** What a payment did. */
export type Settlement =
  | {
      /** The charge is paid: what it is for can be given. */
      outcome: 'paid';
      charge: Charge;
      /** Zero. */
      credit: string;
    }
  | {
      /**
       * The payment did not settle the charge: all of it is credit.
       * `expired`          it was received at or after the charge expired;
       * `amount_mismatch`  it is not exactly what was due (no part
       *                    payments, decided by Henson);
       * `not_open`         the charge was already paid, expired or
       *                    cancelled.
       */
      outcome: 'credited';
      reason: 'expired' | 'amount_mismatch' | 'not_open';
      charge: Charge;
      credit: string;
    };

/**
 * What a confirmed payment does to a charge.
 *
 * - It settles the charge only when the charge is OPEN, the money was
 *   received before `expiresAt`, and the amount is exactly `due`. The
 *   charge becomes PAID at `receivedAt`, and nothing is credit.
 * - `receivedAt` is when the money was received, as the provider says,
 *   not when HK learnt of it: a confirmation that arrives late for money
 *   received in time settles the charge.
 * - Otherwise the whole payment is credit (decided by Henson), and the
 *   charge is not paid. A charge found expired becomes EXPIRED, and the
 *   credit that was applied to it is given back with the payment.
 * - The reasons are checked in this order: not open, expired, amount.
 * - Refused when the payment's amount is not in minor units or is not
 *   more than zero, or `receivedAt` is not an instant. A payment in
 *   another currency is refused (BILLING_FIELD_INVALID, currency): it is
 *   never converted here.
 */
export const settleCharge: (input: {
  charge: Charge;
  payment: { amount: string; currency: string; receivedAt: string };
}) => Result<Settlement> = () => notImplemented();

/**
 * A charge as it stands at `now`: EXPIRED when it was open and its time
 * has passed, with the credit that was applied to it given back;
 * unchanged otherwise, with nothing given back.
 */
export const chargeAt: (input: {
  charge: Charge;
  now: string;
}) => Result<{ charge: Charge; creditReturned: string }> = () =>
  notImplemented();

/**
 * Cancels an open charge: nothing is owed for it any more. The credit
 * that was applied to it is given back. Refused (BILLING_CHARGE_NOT_OPEN)
 * for a charge that is paid, expired or cancelled.
 */
export const cancelCharge: (input: {
  charge: Charge;
}) => Result<{ charge: Charge; creditReturned: string }> = () =>
  notImplemented();
