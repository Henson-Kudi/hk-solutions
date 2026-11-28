import {
  INVITE_RULES,
  holdsVerified,
  inviteExpiry,
  isInviteExpired,
  judgeInvite,
  judgeInviteResend,
  type Invite,
} from './invite';
import type { UserIdentifier } from './user';

// Every phone number, email and id in this file is invented.

const NOW = '2026-11-28T09:00:00.000Z';
const at = (seconds: number): string =>
  new Date(Date.parse(NOW) + seconds * 1000).toISOString();

const PHONE = { kind: 'phone', value: '+237600000001' } as const;
const EMAIL = { kind: 'email', value: 'cy@example.test' } as const;

const invite = (overrides: Partial<Invite> = {}): Invite => ({
  id: 'invite-1',
  identifier: PHONE,
  roleId: 'role-1',
  branchIds: null,
  status: 'pending',
  invitedBy: 'user-owner',
  tokenHash: 'hash-1',
  createdAt: NOW,
  expiresAt: inviteExpiry(new Date(NOW)),
  lastSentAt: NOW,
  sendCount: 1,
  acceptedBy: null,
  acceptedAt: null,
  version: 1,
  ...overrides,
});

const holding = (
  ...identifiers: UserIdentifier[]
): { identifiers: UserIdentifier[] } => ({ identifiers });

describe('invite rules', () => {
  it('are the ones the ADR records', () => {
    expect(INVITE_RULES).toEqual({
      validDays: 7,
      resendGapSeconds: 60,
      maxSends: 5,
      maxPendingPerBusiness: 50,
      maxCreatedPerDay: 50,
    });
  });
});

describe('inviteExpiry and isInviteExpired', () => {
  it('give an invite seven days', () => {
    expect(inviteExpiry(new Date(NOW))).toBe('2026-12-05T09:00:00.000Z');
  });

  it('count the last instant as still valid, and the next as expired', () => {
    const expiresAt = inviteExpiry(new Date(NOW));
    expect(isInviteExpired({ expiresAt }, expiresAt)).toBe(false);
    expect(isInviteExpired({ expiresAt }, '2026-12-05T09:00:00.001Z')).toBe(
      true,
    );
    expect(isInviteExpired({ expiresAt }, NOW)).toBe(false);
  });
});

describe('holdsVerified', () => {
  it('is true only for the same identifier, verified', () => {
    expect(holdsVerified(holding({ ...PHONE, verifiedAt: NOW }), PHONE)).toBe(
      true,
    );
    expect(holdsVerified(holding({ ...PHONE, verifiedAt: null }), PHONE)).toBe(
      false,
    );
    expect(holdsVerified(holding({ ...EMAIL, verifiedAt: NOW }), PHONE)).toBe(
      false,
    );
    expect(
      holdsVerified(
        holding({ kind: 'phone', value: '+237600000002', verifiedAt: NOW }),
        PHONE,
      ),
    ).toBe(false);
    expect(holdsVerified(holding(), PHONE)).toBe(false);
  });

  it('does not take a phone number for an email with the same text', () => {
    expect(
      holdsVerified(holding({ ...PHONE, verifiedAt: NOW }), {
        kind: 'email',
        value: PHONE.value,
      }),
    ).toBe(false);
  });
});

describe('judgeInvite', () => {
  const user = holding({ ...PHONE, verifiedAt: NOW });
  const presented = { tokenHash: 'hash-1', now: NOW, user };

  it('accepts a waiting invite, with its own token, for the person it was sent to', () => {
    expect(judgeInvite(invite(), presented)).toEqual({ outcome: 'acceptable' });
  });

  it('refuses one that does not exist', () => {
    expect(judgeInvite(null, presented)).toEqual({ outcome: 'invalid' });
  });

  it.each(['accepted', 'cancelled'] as const)(
    'refuses one that is %s',
    (status) => {
      expect(judgeInvite(invite({ status }), presented)).toEqual({
        outcome: 'invalid',
      });
    },
  );

  it('refuses a token that is not the invite’s own', () => {
    expect(
      judgeInvite(invite(), { ...presented, tokenHash: 'hash-2' }),
    ).toEqual({ outcome: 'invalid' });
  });

  it('says so when the invite has expired', () => {
    expect(
      judgeInvite(invite(), { ...presented, now: '2026-12-05T09:00:00.001Z' }),
    ).toEqual({ outcome: 'expired' });
  });

  it('refuses an account that has not verified the invited identifier', () => {
    expect(
      judgeInvite(invite(), {
        ...presented,
        user: holding({ ...PHONE, verifiedAt: null }),
      }),
    ).toEqual({ outcome: 'not_for_you' });
    expect(
      judgeInvite(invite(), {
        ...presented,
        user: holding({ ...EMAIL, verifiedAt: NOW }),
      }),
    ).toEqual({ outcome: 'not_for_you' });
  });

  it('says invalid before it says anything about the person', () => {
    // A cancelled invite tells a stranger nothing about who it was for.
    expect(
      judgeInvite(invite({ status: 'cancelled' }), {
        ...presented,
        user: holding(),
      }),
    ).toEqual({ outcome: 'invalid' });
  });

  it('can be judged without a person, to show the invite before signing in', () => {
    expect(judgeInvite(invite(), { tokenHash: 'hash-1', now: NOW })).toEqual({
      outcome: 'acceptable',
    });
  });
});

describe('judgeInviteResend', () => {
  it('allows a send once the gap has passed', () => {
    expect(judgeInviteResend(invite(), at(60))).toEqual({ allowed: true });
  });

  it('makes the sender wait out the gap, and says how long', () => {
    expect(judgeInviteResend(invite(), at(59))).toEqual({
      allowed: false,
      reason: 'too_soon',
      retryAfterSeconds: 1,
    });
    expect(judgeInviteResend(invite(), at(0.5))).toEqual({
      allowed: false,
      reason: 'too_soon',
      retryAfterSeconds: 60,
    });
  });

  it('asks for no wait when the last send reached nobody', () => {
    expect(judgeInviteResend(invite({ lastSentAt: null }), at(1))).toEqual({
      allowed: true,
    });
  });

  it('stops at five sends', () => {
    expect(judgeInviteResend(invite({ sendCount: 4 }), at(600))).toEqual({
      allowed: true,
    });
    expect(judgeInviteResend(invite({ sendCount: 5 }), at(600))).toEqual({
      allowed: false,
      reason: 'limit',
    });
  });

  it.each(['accepted', 'cancelled'] as const)(
    'refuses an invite that is %s',
    (status) => {
      expect(judgeInviteResend(invite({ status }), at(600))).toEqual({
        allowed: false,
        reason: 'not_pending',
      });
    },
  );

  it('allows an expired invite to be sent again', () => {
    expect(judgeInviteResend(invite(), '2026-12-25T09:00:00.000Z')).toEqual({
      allowed: true,
    });
  });
});
