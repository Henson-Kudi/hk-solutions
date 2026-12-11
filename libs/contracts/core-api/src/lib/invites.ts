import { z } from 'zod';
import { codeChannel } from './identity';

/**
 * Inviting people into a business, and taking an invite up (ADR 0021,
 * ADR 0084). Three callers, so three kinds of route (ADR 0079):
 *
 * - a member of the business invites, lists, resends and cancels, under
 *   /invites, a prefix of the `business` kind. Each write needs an
 *   Idempotency-Key: it sends a message, and a retry must not send two.
 * - anyone holding the link sees what it offers, at /auth/invite (public).
 * - the person, signed in, accepts it at /me/invites/accept (account).
 *
 * The link carries a secret token after "#". A client reads it there and
 * sends it in a request body, never in an address.
 */
export const INVITES_PREFIX = '/invites';

export const CORE_INVITE_ROUTES = {
  /** POST: invites someone. GET: the invites still waiting, newest first. */
  invites: '/invites',
  /** POST: sends a waiting invite again, with a new link. */
  resend: '/invites/:inviteId/resend',
  /** DELETE: cancels a waiting invite. */
  invite: '/invites/:inviteId',
} as const;

/** The secret token from the link. */
const token = z.string().min(1).max(200);
/** "en" or "fr". Anything else is the sender's own language. */
const locale = z.string().max(35).nullable().optional();

export const inviteRequest = z.strictObject({
  /** A phone number with its country code, or an email address. */
  identifier: z.string().min(1).max(320),
  roleId: z.uuid(),
  /** The branches the person may work in, or null or left out for all. */
  branchIds: z.array(z.uuid()).max(500).nullable().optional(),
  locale,
});
export type InviteRequest = z.infer<typeof inviteRequest>;

export const resendInviteRequest = z.strictObject({ locale });
export type ResendInviteRequest = z.infer<typeof resendInviteRequest>;

export const inviteSummary = z.object({
  id: z.uuid(),
  /** Where it was sent, as the business typed it. */
  identifier: z.object({
    kind: z.enum(['phone', 'email']),
    value: z.string(),
  }),
  roleId: z.uuid(),
  branchIds: z.array(z.uuid()).nullable(),
  status: z.enum(['pending', 'accepted', 'cancelled']),
  /** The member who answers for it: who sent it last. */
  invitedBy: z.uuid(),
  /** ISO 8601. */
  createdAt: z.string(),
  /** ISO 8601. */
  expiresAt: z.string(),
  /** True when its time has run out. Sending it again renews it. */
  expired: z.boolean(),
  sendCount: z.number().int().min(0),
  lastSentAt: z.string().nullable(),
});
export type InviteSummary = z.infer<typeof inviteSummary>;

/** An invite made or sent again, and where the message went. */
export const inviteResult = z.object({
  invite: inviteSummary,
  /**
   * Where the message went, masked, or null when no channel took it: the
   * invite exists, and can be sent again without waiting.
   */
  sent: z
    .object({
      kind: z.enum(['phone', 'email']),
      destination: z.string(),
      channel: codeChannel,
    })
    .nullable(),
});
export type InviteResult = z.infer<typeof inviteResult>;

export const waitingInvites = z.object({ invites: z.array(inviteSummary) });
export type WaitingInvites = z.infer<typeof waitingInvites>;

/** For the preview and for accepting: the token from the link. */
export const inviteTokenRequest = z.strictObject({ token });
export type InviteTokenRequest = z.infer<typeof inviteTokenRequest>;

/** What a person sees on opening an invite link, before accepting. */
export const invitePreview = z.object({
  /** The business's name, or null when it is not known. */
  businessName: z.string().nullable(),
  role: z.object({ id: z.uuid(), name: z.string() }),
  /** Whether the person must sign in with a phone number or an email. */
  kind: z.enum(['phone', 'email']),
  /** That phone number or email, masked. */
  destination: z.string(),
  /** ISO 8601. */
  expiresAt: z.string(),
});
export type InvitePreview = z.infer<typeof invitePreview>;

/**
 * The person is now a member. The business appears in /me/businesses,
 * where a client finds it to enter.
 */
export const inviteAccepted = z.object({
  membershipId: z.uuid(),
  roleId: z.uuid(),
  branchIds: z.array(z.uuid()).nullable(),
  /** ISO 8601. */
  joinedAt: z.string(),
});
export type InviteAccepted = z.infer<typeof inviteAccepted>;
