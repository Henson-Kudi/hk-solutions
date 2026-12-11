import type { IdentifierKind } from './identifier';

/**
 * Adding or changing a phone number or email (ADR 0087, ADR 0092).
 *
 * A SIM swap's usual first move is to change where the codes go. So for
 * seven days after a change:
 *   - the phone number or email it replaced, and the person's others, can
 *     cancel it with the link in the notice they were sent;
 *   - the one it replaced is held: nobody else can sign up with it, so a
 *     cancel can always give it back;
 *   - the new one cannot start a tier 2 recovery;
 *   - no other change of the same kind can be made.
 *
 * Adding one the person did not have is a change from nothing, under the
 * same rules: an attacker with a session could add their own email as
 * easily as change one.
 */
export const IDENTIFIER_CHANGE_RULES = {
  /** How long a change can be cancelled, and everything above lasts. */
  settleSeconds: 7 * 24 * 60 * 60,
} as const;

export const IDENTIFIER_CHANGE_STATUSES = [
  /** Made: cancellable until it settles. */
  'made',
  /** Cancelled with a notice's link: the old one was given back. */
  'cancelled',
] as const;
export type IdentifierChangeStatus =
  (typeof IDENTIFIER_CHANGE_STATUSES)[number];

export interface IdentifierChange {
  id: string;
  userId: string;
  kind: IdentifierKind;
  /**
   * The verified phone number or email it replaced, or null when the person
   * had none of this kind: an addition.
   */
  oldValue: string | null;
  /** The phone number or email it put in place, proved with a code. */
  newValue: string;
  /** A hash of the token in the notices' cancel link. Never the token. */
  cancelTokenHash: string;
  status: IdentifierChangeStatus;
  /** ISO 8601 instants. */
  madeAt: string;
  /** When it can no longer be cancelled, and the holds end. */
  settlesAt: string;
  /** When it was cancelled. Null unless cancelled. */
  cancelledAt: string | null;
}

/** When a change made at `now` settles. */
export const identifierChangeSettlesAt = (now: Date): string =>
  new Date(
    now.getTime() + IDENTIFIER_CHANGE_RULES.settleSeconds * 1000,
  ).toISOString();

/**
 * Whether a change still binds at `now`: made, and not yet settled. Only
 * then can it be cancelled, does it hold the old value, block recovery by
 * the new one and block another change of its kind.
 */
export const isUnsettled = (change: IdentifierChange, now: Date): boolean =>
  change.status === 'made' && now.toISOString() < change.settlesAt;

/** Seconds from `now` until a change settles; 0 once it has. */
export const secondsUntilSettled = (
  change: IdentifierChange,
  now: Date,
): number =>
  Math.max(
    0,
    Math.ceil((new Date(change.settlesAt).getTime() - now.getTime()) / 1000),
  );
