import { sameIdentifier, type Identifier } from './identifier';
import type { User } from './user';

/**
 * Invites: how a person who is not yet a member is offered a place in a
 * business.
 *
 * An invite is addressed to a phone number or an email, carries a role and
 * perhaps a list of branches, and is sent as a link. The link holds a random
 * token; only a hash of the token is stored. The person accepts while signed
 * in to an account that has verified that same phone number or email, and
 * becomes a member.
 */
export const INVITE_RULES = {
  /** How long an invite can be accepted for. */
  validDays: 7,
  /** The shortest wait between two sends of one invite. */
  resendGapSeconds: 60,
  /** How many times one invite can be sent, the first time included. */
  maxSends: 5,
  /** Invites of one business that can be waiting at once. */
  maxPendingPerBusiness: 50,
  /** New invites one business can make in 24 hours. */
  maxCreatedPerDay: 50,
} as const;

export const INVITE_STATUSES = ['pending', 'accepted', 'cancelled'] as const;

export type InviteStatus = (typeof INVITE_STATUSES)[number];

export interface Invite {
  id: string;
  /** Who is invited: the phone number or email the link is sent to. */
  identifier: Identifier;
  roleId: string;
  /** The branches the person will be limited to, or null for every branch. */
  branchIds: readonly string[] | null;
  status: InviteStatus;
  /**
   * The member who answers for the invite: whoever sent it last. The invite
   * is honoured only while this member could still add the person directly.
   */
  invitedBy: string;
  /** The hash of the token in the link. The token itself is never stored. */
  tokenHash: string;
  /** ISO 8601 instants. */
  createdAt: string;
  expiresAt: string;
  /** When it was last sent, or null when the last send reached nobody. */
  lastSentAt: string | null;
  /** How many times it has been sent. */
  sendCount: number;
  acceptedBy: string | null;
  acceptedAt: string | null;
  version: number;
}

/** When an invite made or sent again at `now` stops working. */
export const inviteExpiry = (now: Date): string =>
  new Date(
    now.getTime() + INVITE_RULES.validDays * 24 * 60 * 60 * 1000,
  ).toISOString();

/** Whether the invite's time has run out. The last instant still counts. */
export const isInviteExpired = (
  invite: Pick<Invite, 'expiresAt'>,
  now: string,
): boolean => Date.parse(now) > Date.parse(invite.expiresAt);

/** Whether the person has proved they hold the identifier. */
export const holdsVerified = (
  user: Pick<User, 'identifiers'>,
  identifier: Identifier,
): boolean =>
  user.identifiers.some(
    (held) => held.verifiedAt !== null && sameIdentifier(held, identifier),
  );

export type InviteVerdict =
  | { outcome: 'acceptable' }
  /** Unknown, cancelled, already used, or reached with a token that is not its own. */
  | { outcome: 'invalid' }
  | { outcome: 'expired' }
  /** The account has not verified the phone number or email it was sent to. */
  | { outcome: 'not_for_you' };

/**
 * Judges an invite a person is trying to use.
 *
 * `tokenHash` is the hash of the token they presented. It is compared with
 * the invite's own, so a pointer that led to the wrong invite opens nothing.
 * `user` is left out when the invite is only being looked at.
 */
export const judgeInvite = (
  invite: Invite | null,
  presented: {
    tokenHash: string;
    now: string;
    user?: Pick<User, 'identifiers'>;
  },
): InviteVerdict => {
  if (
    !invite ||
    invite.status !== 'pending' ||
    invite.tokenHash !== presented.tokenHash
  ) {
    return { outcome: 'invalid' };
  }
  if (isInviteExpired(invite, presented.now)) return { outcome: 'expired' };
  if (presented.user && !holdsVerified(presented.user, invite.identifier)) {
    return { outcome: 'not_for_you' };
  }
  return { outcome: 'acceptable' };
};

export type InviteResendVerdict =
  | { allowed: true }
  | { allowed: false; reason: 'not_pending' | 'limit' }
  | { allowed: false; reason: 'too_soon'; retryAfterSeconds: number };

/** Whether an invite may be sent again at `now`. An expired one may: sending renews it. */
export const judgeInviteResend = (
  invite: Pick<Invite, 'status' | 'sendCount' | 'lastSentAt'>,
  now: string,
): InviteResendVerdict => {
  if (invite.status !== 'pending') {
    return { allowed: false, reason: 'not_pending' };
  }
  if (invite.sendCount >= INVITE_RULES.maxSends) {
    return { allowed: false, reason: 'limit' };
  }
  if (invite.lastSentAt !== null) {
    const waited = (Date.parse(now) - Date.parse(invite.lastSentAt)) / 1000;
    if (waited < INVITE_RULES.resendGapSeconds) {
      return {
        allowed: false,
        reason: 'too_soon',
        retryAfterSeconds: Math.ceil(INVITE_RULES.resendGapSeconds - waited),
      };
    }
  }
  return { allowed: true };
};
