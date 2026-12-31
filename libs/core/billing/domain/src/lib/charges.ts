import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  type Result,
} from '@hk/platform/universal';
import { CHARGE_TAX_TREATMENTS, type ChargeTax } from './charge-tax';

/**
 * What a business owes, and what a payment settles (ADR 0048).
 * ⚑ Money path.
 *
 * The rules were fixed, with their tests, before this code: see
 * charges.failure.spec.ts and charges.property.spec.ts.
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
  /** What it is for costs, before tax. */
  amount: string;
  /**
   * The tax it was issued with (ADR 0128), when HK had a standing in the
   * business's country then. Absent otherwise: the charge costs `amount`.
   */
  tax?: ChargeTax;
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

const DAY_MS = 86_400_000;
const AMOUNT = /^\d+(\.\d+)?$/;

const invalid = <T>(field: string, reason: string): Result<T> =>
  err(
    new DomainError(CHARGE_ERRORS.FIELD_INVALID, 'A field is not valid.', {
      kind: 'validation',
      details: { field, reason },
    }),
  );

/** The time of an ISO instant, or null. */
const timeOf = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

const iso = (time: number): string => new Date(time).toISOString();

const isDays = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The currency's minor units, or null when it is not a three-letter code. */
const minorOf = (currency: unknown): number | null => {
  const parsed =
    typeof currency === 'string' ? parseCurrencyCode(currency) : null;
  return parsed?.ok ? minorUnitsOf(parsed.value) : null;
};

/** A non-negative amount in the currency's minor units, or null. */
const amountOf = (value: unknown, minor: number): Decimal | null => {
  if (typeof value !== 'string' || !AMOUNT.test(value)) return null;
  const amount = Decimal.from(value);
  return amount.decimalPlaces() <= minor ? amount : null;
};

/**
 * When the renewal charge of a period is issued: `renewalLeadDays` before
 * the period ends. Refused when the end is not an instant or the days are
 * not a whole number from 0.
 */
export const renewalIssueAt = (input: {
  periodEndsAt: string;
  renewalLeadDays: number;
}): Result<string> => {
  const end = timeOf(input.periodEndsAt);
  if (end === null) return invalid('periodEndsAt', 'invalid');
  if (!isDays(input.renewalLeadDays))
    return invalid('renewalLeadDays', 'invalid');
  return ok(iso(end - input.renewalLeadDays * DAY_MS));
};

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
export const chargeExpiryOf = (input: {
  kind: ChargeKind;
  issuedAt: string;
  previousEndsAt: string | null;
  periodEndsAt: string | null;
  policy: ChargePolicy;
}): Result<string> => {
  if (!(CHARGE_KINDS as readonly unknown[]).includes(input.kind))
    return invalid('kind', 'invalid');
  const issued = timeOf(input.issuedAt);
  if (issued === null) return invalid('issuedAt', 'invalid');
  const { policy } = input;
  if (
    !isDays(policy.graceDays) ||
    !isDays(policy.renewalLeadDays) ||
    !isDays(policy.chargeValidDays)
  ) {
    return invalid('policy', 'invalid');
  }
  let expires: number;
  if (input.kind === 'renewal') {
    if (input.previousEndsAt === null)
      return invalid('previousEndsAt', 'required');
    const previous = timeOf(input.previousEndsAt);
    if (previous === null) return invalid('previousEndsAt', 'invalid');
    expires = previous + policy.graceDays * DAY_MS;
  } else if (input.kind === 'addition') {
    if (input.periodEndsAt === null) return invalid('periodEndsAt', 'required');
    const end = timeOf(input.periodEndsAt);
    if (end === null) return invalid('periodEndsAt', 'invalid');
    expires = end;
  } else {
    expires = issued + policy.chargeValidDays * DAY_MS;
  }
  if (expires <= issued) return invalid('expiresAt', 'not_after_issue');
  return ok(iso(expires));
};

/** A charge as issued, and the credit the business has left. */
export interface IssuedCharge {
  charge: Charge;
  creditLeft: string;
}

/**
 * Issues a charge, using the business's credit first.
 *
 * - With a tax (ADR 0128), the total is the amount and the tax; without
 *   one, the total is the amount.
 * - Credit is applied up to the total: `due` is what remains.
 * - When credit covers it all, the charge is PAID at once, at `issuedAt`,
 *   with nothing due.
 * - A charge of zero is PAID at once too: there is nothing to collect.
 * - Refused when the amount or the credit is not in the currency's minor
 *   units or is negative, the currency is not a three-letter code, the
 *   kind or the collection is not one, an instant is not one, or
 *   `expiresAt` is not after `issuedAt`.
 */
export const issueCharge = (input: {
  id: string;
  kind: ChargeKind;
  currency: string;
  amount: string;
  /**
   * The tax to add (chargeTaxOf), or null or absent for none. With a tax,
   * the credit is taken off the total, and what is due is the total less
   * it (ADR 0128).
   */
  tax?: Omit<ChargeTax, 'total'> | null;
  credit: string;
  collection: Collection;
  issuedAt: string;
  expiresAt: string;
}): Result<IssuedCharge> => {
  if (typeof input.id !== 'string' || input.id === '')
    return invalid('id', 'invalid');
  if (!(CHARGE_KINDS as readonly unknown[]).includes(input.kind))
    return invalid('kind', 'invalid');
  if (input.collection !== 'manual' && input.collection !== 'automatic')
    return invalid('collection', 'invalid');
  const minor = minorOf(input.currency);
  if (minor === null) return invalid('currency', 'invalid');
  const amount = amountOf(input.amount, minor);
  if (!amount) return invalid('amount', 'invalid');
  const credit = amountOf(input.credit, minor);
  if (!credit) return invalid('credit', 'invalid');
  const issued = timeOf(input.issuedAt);
  if (issued === null) return invalid('issuedAt', 'invalid');
  const expires = timeOf(input.expiresAt);
  if (expires === null) return invalid('expiresAt', 'invalid');
  if (expires <= issued) return invalid('expiresAt', 'not_after_issue');

  let tax: ChargeTax | null = null;
  if (input.tax) {
    const given = input.tax;
    if (
      !(CHARGE_TAX_TREATMENTS as readonly unknown[]).includes(given.treatment)
    )
      return invalid('tax.treatment', 'invalid');
    if (typeof given.standingId !== 'string' || given.standingId === '')
      return invalid('tax.standingId', 'invalid');
    const taxAmount = amountOf(given.amount, minor);
    if (!taxAmount) return invalid('tax.amount', 'invalid');
    // Only the standard tax is charged; under the others nothing is added.
    if (given.treatment !== 'standard' && !taxAmount.isZero())
      return invalid('tax.amount', 'not_charged_under_treatment');
    tax = {
      treatment: given.treatment,
      standingId: given.standingId,
      taxCode: given.taxCode ?? null,
      amount: taxAmount.toFixed(minor),
      total: amount.plus(taxAmount).toFixed(minor),
    };
  }

  const total = tax ? Decimal.from(tax.total) : amount;
  const applied = Decimal.min(total, credit);
  const due = total.minus(applied);
  const paid = due.isZero();
  return ok({
    charge: {
      id: input.id,
      kind: input.kind,
      currency: input.currency,
      amount: amount.toFixed(minor),
      creditApplied: applied.toFixed(minor),
      due: due.toFixed(minor),
      status: paid ? 'PAID' : 'OPEN',
      collection: input.collection,
      issuedAt: iso(issued),
      expiresAt: iso(expires),
      paidAt: paid ? iso(issued) : null,
      ...(tax ? { tax } : {}),
    },
    creditLeft: credit.minus(applied).toFixed(minor),
  });
};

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
export const settleCharge = (input: {
  charge: Charge;
  payment: { amount: string; currency: string; receivedAt: string };
}): Result<Settlement> => {
  const { charge, payment } = input;
  const minor = minorOf(charge.currency);
  if (minor === null || payment.currency !== charge.currency)
    return invalid('currency', 'invalid');
  const amount = amountOf(payment.amount, minor);
  if (!amount || !amount.isPositive()) return invalid('amount', 'invalid');
  const received = timeOf(payment.receivedAt);
  if (received === null) return invalid('receivedAt', 'invalid');
  const text = (value: Decimal): string => value.toFixed(minor);

  if (charge.status !== 'OPEN') {
    return ok({
      outcome: 'credited',
      reason: 'not_open',
      charge,
      credit: text(amount),
    });
  }
  if (received >= (timeOf(charge.expiresAt) ?? 0)) {
    return ok({
      outcome: 'credited',
      reason: 'expired',
      charge: { ...charge, status: 'EXPIRED' },
      // The payment, and the credit the charge had used.
      credit: text(amount.plus(charge.creditApplied)),
    });
  }
  if (!amount.equals(charge.due)) {
    return ok({
      outcome: 'credited',
      reason: 'amount_mismatch',
      charge,
      credit: text(amount),
    });
  }
  return ok({
    outcome: 'paid',
    charge: { ...charge, status: 'PAID', paidAt: iso(received) },
    credit: text(Decimal.ZERO),
  });
};

/**
 * A charge as it stands at `now`: EXPIRED when it was open and its time
 * has passed, with the credit that was applied to it given back;
 * unchanged otherwise, with nothing given back.
 */
export const chargeAt = (input: {
  charge: Charge;
  now: string;
}): Result<{ charge: Charge; creditReturned: string }> => {
  const now = timeOf(input.now);
  if (now === null) return invalid('now', 'invalid');
  const { charge } = input;
  const minor = minorOf(charge.currency) ?? 0;
  if (charge.status === 'OPEN' && now >= (timeOf(charge.expiresAt) ?? 0)) {
    return ok({
      charge: { ...charge, status: 'EXPIRED' },
      creditReturned: charge.creditApplied,
    });
  }
  return ok({ charge, creditReturned: Decimal.ZERO.toFixed(minor) });
};

/**
 * Cancels an open charge: nothing is owed for it any more. The credit
 * that was applied to it is given back. Refused (BILLING_CHARGE_NOT_OPEN)
 * for a charge that is paid, expired or cancelled.
 */
export const cancelCharge = (input: {
  charge: Charge;
}): Result<{ charge: Charge; creditReturned: string }> => {
  if (input.charge.status !== 'OPEN') {
    return err(
      new DomainError(
        CHARGE_ERRORS.CHARGE_NOT_OPEN,
        'The charge is not open.',
        {
          kind: 'conflict',
        },
      ),
    );
  }
  return ok({
    charge: { ...input.charge, status: 'CANCELLED' },
    creditReturned: input.charge.creditApplied,
  });
};
