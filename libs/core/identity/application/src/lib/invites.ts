import type { Messenger } from '@hk/core/comms/application';
import type { Channel } from '@hk/core/comms/domain';
import {
  IDENTITY_ERRORS,
  INVITE_RULES,
  canSignIn,
  channelsFor,
  inviteExpiry,
  isInviteExpired,
  judgeInvite,
  judgeInviteResend,
  maskIdentifier,
  parseBranchScope,
  parseIdentifier,
  type Identifier,
  type Invite,
  type InviteStatus,
  type Membership,
} from '@hk/core/identity/domain';
import {
  DEFAULT_LOCALE,
  isDomainError,
  type Clock,
  type DomainError,
  type Locale,
} from '@hk/platform/universal';
import {
  conflict,
  createAccessCore,
  denied,
  notFound,
  type Acting,
} from './access-core';
import { inviteMessage } from './invite-messages';
import { identityFailure } from './otp-flow';
import type {
  AccessAudit,
  AccessUnitOfWork,
  BusinessNames,
  BusinessScope,
  InviteRepository,
  InviteTokenDirectory,
  MembershipDirectory,
  MembershipRepository,
  ProductEntitlements,
  RoleRepository,
  TokenCodec,
  UserRepository,
} from './ports';

/**
 * Invites: offering a place in a business to someone who is not a member,
 * and taking it up.
 *
 * None of these runs offline: an invite is sent by the server and accepted
 * on it.
 */
export const INVITE_USE_CASES = {
  inviteMember: { name: 'core.identity.invite_member', offline: false },
  resendInvite: { name: 'core.identity.resend_invite', offline: false },
  cancelInvite: { name: 'core.identity.cancel_invite', offline: false },
  listInvites: { name: 'core.identity.list_invites', offline: false },
  previewInvite: { name: 'core.identity.preview_invite', offline: false },
  acceptInvite: { name: 'core.identity.accept_invite', offline: false },
} as const;

/** An invite as the business sees it. The token's hash is not part of it. */
export interface InviteSummary {
  id: string;
  /** The phone number or email it was sent to, as the business typed it. */
  identifier: Identifier;
  roleId: string;
  branchIds: readonly string[] | null;
  status: InviteStatus;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  /** True when its time has run out. Sending it again renews it. */
  expired: boolean;
  sendCount: number;
  lastSentAt: string | null;
}

/** Where an invite went, in a form safe to show. */
export interface InviteSent {
  kind: Identifier['kind'];
  /** The masked destination: "+237•••••001". */
  destination: string;
  channel: Channel;
}

export interface InviteResult {
  invite: InviteSummary;
  /**
   * Where the message went, or null when no channel took it. The invite
   * still exists then, and can be sent again without waiting.
   */
  sent: InviteSent | null;
}

/** What a person is shown when they open an invite link, before accepting. */
export interface InvitePreview {
  /** The business's name, or null when it is not known. */
  businessName: string | null;
  role: { id: string; name: string };
  kind: Identifier['kind'];
  /** The masked phone number or email the person must sign in with. */
  destination: string;
  expiresAt: string;
}

export interface InvitesOptions {
  users: UserRepository;
  roles: RoleRepository;
  memberships: MembershipRepository;
  directory: MembershipDirectory;
  invites: InviteRepository;
  inviteTokens: InviteTokenDirectory;
  unitOfWork: AccessUnitOfWork;
  entitlements: ProductEntitlements;
  /** Optional: where changes are recorded. */
  audit?: AccessAudit;
  tokenCodec: TokenCodec;
  messenger: Messenger;
  businesses: BusinessNames;
  clock: Clock;
  /** Makes ids. A UUID v7 generator in production. */
  newId: () => string;
  /** The product's name, as it appears in messages. */
  appName: string;
  /** The address a person opens to accept, built around the token. */
  inviteLink: (token: string) => string;
}

export interface InvitesService {
  /**
   * Invites the holder of a phone number or email to the business, with a
   * role and perhaps a list of branches, and sends them the link.
   */
  inviteMember(
    input: Acting & {
      /** A phone number with its country code, or an email address. */
      identifier: string;
      roleId: string;
      branchIds?: readonly string[] | null;
      /** The language of the message. The sender's own when left out. */
      locale?: Locale;
    },
  ): Promise<InviteResult>;
  /**
   * Sends a waiting invite again, with a new link: the old one stops
   * working. The sender becomes the member who answers for the invite, and
   * its seven days start again.
   */
  resendInvite(
    input: Acting & { inviteId: string; locale?: Locale },
  ): Promise<InviteResult>;
  /** Cancels a waiting invite. Its link stops working. */
  cancelInvite(input: Acting & { inviteId: string }): Promise<void>;
  /** The invites still waiting, newest first. */
  listInvites(acting: Acting): Promise<InviteSummary[]>;
  /**
   * What an invite link offers, for the page a person lands on. Needs no
   * account: the token is the proof.
   */
  previewInvite(input: { token: string }): Promise<InvitePreview>;
  /**
   * Takes up an invite. The signed-in account must have verified the phone
   * number or email the invite was sent to.
   */
  acceptInvite(input: { token: string; userId: string }): Promise<Membership>;
}

const invalid = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.INVITE_INVALID,
    'This invitation can no longer be used. Ask the business to send a new one.',
    undefined,
    'conflict',
  );

const expired = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.INVITE_EXPIRED,
    'This invitation has expired. Ask the business to send it again.',
    undefined,
    'conflict',
  );

const summaryOf = (invite: Invite, now: string): InviteSummary => ({
  id: invite.id,
  identifier: invite.identifier,
  roleId: invite.roleId,
  branchIds: invite.branchIds,
  status: invite.status,
  invitedBy: invite.invitedBy,
  createdAt: invite.createdAt,
  expiresAt: invite.expiresAt,
  expired: isInviteExpired(invite, now),
  sendCount: invite.sendCount,
  lastSentAt: invite.lastSentAt,
});

export const createInvites = (options: InvitesOptions): InvitesService => {
  const {
    users,
    roles,
    memberships,
    invites,
    inviteTokens,
    unitOfWork,
    tokenCodec,
    messenger,
    businesses,
    clock,
    newId,
    appName,
    inviteLink,
  } = options;

  const {
    nowIso,
    record,
    actorIn,
    assignableRole,
    mustBeWithinBranches,
    admit,
  } = createAccessCore({
    roles,
    memberships,
    directory: options.directory,
    entitlements: options.entitlements,
    audit: options.audit,
    clock,
    newId,
  });

  /** The language of the message: the one asked for, or the sender's own. */
  const localeFor = async (
    asked: Locale | undefined,
    senderUserId: string,
  ): Promise<Locale> =>
    asked ??
    (await unitOfWork.system(() => users.findById(senderUserId)))?.locale ??
    DEFAULT_LOCALE;

  /**
   * Sends the link, after the invite is saved: a transaction must not wait
   * on a provider. When no channel takes the message, the invite is marked
   * as not sent, so it can be sent again at once.
   */
  const send = async (
    scope: BusinessScope,
    invite: Invite,
    token: string,
    locale: Locale,
  ): Promise<InviteResult> => {
    // A name that cannot be read does not stop an invite: the message says
    // "A business" instead.
    const businessName = await businesses.nameOf(scope).catch(() => null);
    const messages = channelsFor(invite.identifier.kind)
      .map((channel) =>
        inviteMessage({
          channel,
          identifier: invite.identifier,
          link: inviteLink(token),
          businessName,
          locale,
          appName,
          days: INVITE_RULES.validDays,
        }),
      )
      .filter((message) => message !== null);
    // A second copy of the same link is harmless, so a channel that times
    // out does not stop the next one being tried.
    const outcome = await messenger.sendFirst(messages, {
      onUnknown: 'continue',
    });
    if (outcome.delivered) {
      return {
        invite: summaryOf(invite, nowIso()),
        sent: {
          kind: invite.identifier.kind,
          destination: maskIdentifier(invite.identifier),
          channel: outcome.receipt.channel,
        },
      };
    }
    const unsent = await unitOfWork.tenant(scope, async () => {
      const current = await invites.findById(invite.id);
      return current && current.version === invite.version
        ? invites.update({ ...current, lastSentAt: null })
        : (current ?? invite);
    });
    return { invite: summaryOf(unsent, nowIso()), sent: null };
  };

  const inviteMember: InvitesService['inviteMember'] = async (input) => {
    const identifier = parseIdentifier(input.identifier);
    if (!identifier.ok) throw identifier.error;
    const branches = parseBranchScope(input.branchIds);
    if (!branches.ok) throw branches.error;

    // Outside any business: does an account hold this identifier already?
    // It is used only to refuse inviting someone who is a member.
    const invitee = await unitOfWork.system(() =>
      users.findByIdentifier(identifier.value),
    );
    const now = clock.now();
    const token = tokenCodec.generate('invite');

    const invite = await unitOfWork.tenant(input.scope, async () => {
      const actor = await actorIn(input, 'members:invite');
      const role = await assignableRole(input.roleId, actor.granted);
      mustBeWithinBranches(actor, branches.value);
      if (invitee) {
        const membership = await memberships.findByUser(invitee.id);
        if (membership && membership.status !== 'removed') {
          throw conflict(
            IDENTITY_ERRORS.MEMBER_EXISTS,
            'This person is already a member of the business.',
          );
        }
      }
      const waiting = await invites.findPendingFor(identifier.value);
      if (waiting && !isInviteExpired(waiting, now.toISOString())) {
        throw conflict(
          IDENTITY_ERRORS.INVITE_EXISTS,
          'An invite to this phone number or email is already waiting. Send it again instead.',
        );
      }
      if (waiting) {
        // An expired invite makes way for the new one.
        await invites.update({ ...waiting, status: 'cancelled' });
        await inviteTokens.removeForInvite(waiting.id);
        await record(input.scope, {
          actorUserId: input.actorUserId,
          action: 'delete',
          entityType: 'core.invite',
          entityId: waiting.id,
          details: { change: 'replace_expired' },
        });
      }
      if (
        (await invites.countWaiting(now.toISOString())) >=
        INVITE_RULES.maxPendingPerBusiness
      ) {
        throw conflict(
          IDENTITY_ERRORS.INVITE_LIMIT,
          'Too many invites are waiting. Cancel some, or wait for them to be accepted.',
          { max: INVITE_RULES.maxPendingPerBusiness },
        );
      }
      const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      if (
        (await invites.countCreatedSince(dayAgo.toISOString())) >=
        INVITE_RULES.maxCreatedPerDay
      ) {
        throw conflict(
          IDENTITY_ERRORS.INVITE_LIMIT,
          'Too many invites were made today. Try again tomorrow.',
          { maxPerDay: INVITE_RULES.maxCreatedPerDay },
        );
      }
      const created: Invite = {
        id: newId(),
        identifier: identifier.value,
        roleId: role.id,
        branchIds: branches.value,
        status: 'pending',
        invitedBy: input.actorUserId,
        tokenHash: tokenCodec.hash(token),
        createdAt: now.toISOString(),
        expiresAt: inviteExpiry(now),
        lastSentAt: now.toISOString(),
        sendCount: 1,
        acceptedBy: null,
        acceptedAt: null,
        version: 1,
      };
      await invites.create(created);
      await inviteTokens.put({
        tokenHash: created.tokenHash,
        tenantId: input.scope.tenantId,
        businessId: input.scope.businessId,
        inviteId: created.id,
      });
      await record(input.scope, {
        actorUserId: input.actorUserId,
        action: 'create',
        entityType: 'core.invite',
        entityId: created.id,
        // Never the phone number or email itself: only which kind it was.
        details: { kind: created.identifier.kind, roleId: role.id },
      });
      return created;
    });

    return send(
      input.scope,
      invite,
      token,
      await localeFor(input.locale, input.actorUserId),
    );
  };

  const resendInvite: InvitesService['resendInvite'] = async (input) => {
    const now = clock.now();
    const token = tokenCodec.generate('invite');

    const invite = await unitOfWork.tenant(input.scope, async () => {
      const actor = await actorIn(input, 'members:invite');
      const found = await invites.findById(input.inviteId);
      if (!found) throw notFound(IDENTITY_ERRORS.INVITE_NOT_FOUND, 'invite');
      const verdict = judgeInviteResend(found, now.toISOString());
      if (!verdict.allowed) {
        switch (verdict.reason) {
          case 'too_soon':
            throw conflict(
              IDENTITY_ERRORS.INVITE_RESEND_TOO_SOON,
              'The invite was sent a moment ago. Wait before sending it again.',
              { retryAfterSeconds: verdict.retryAfterSeconds },
            );
          case 'limit':
            throw conflict(
              IDENTITY_ERRORS.INVITE_RESEND_LIMIT,
              'The invite has been sent as often as is allowed. Cancel it and make a new one.',
              { max: INVITE_RULES.maxSends },
            );
          default:
            throw invalid();
        }
      }
      // Whoever sends it again answers for it, so must be able to give the
      // role and the branches themselves.
      await assignableRole(found.roleId, actor.granted);
      mustBeWithinBranches(actor, found.branchIds);
      const updated = await invites.update({
        ...found,
        invitedBy: input.actorUserId,
        tokenHash: tokenCodec.hash(token),
        expiresAt: inviteExpiry(now),
        lastSentAt: now.toISOString(),
        sendCount: found.sendCount + 1,
      });
      // The new pointer replaces the old one: the old link is dead.
      await inviteTokens.put({
        tokenHash: updated.tokenHash,
        tenantId: input.scope.tenantId,
        businessId: input.scope.businessId,
        inviteId: updated.id,
      });
      await record(input.scope, {
        actorUserId: input.actorUserId,
        action: 'update',
        entityType: 'core.invite',
        entityId: updated.id,
        details: { change: 'resend', sendCount: updated.sendCount },
      });
      return updated;
    });

    return send(
      input.scope,
      invite,
      token,
      await localeFor(input.locale, input.actorUserId),
    );
  };

  const cancelInvite: InvitesService['cancelInvite'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      await actorIn(input, 'members:invite');
      const found = await invites.findById(input.inviteId);
      if (!found) throw notFound(IDENTITY_ERRORS.INVITE_NOT_FOUND, 'invite');
      // Cancelling twice changes nothing.
      if (found.status === 'cancelled') return;
      if (found.status !== 'pending') throw invalid();
      await invites.update({ ...found, status: 'cancelled' });
      await inviteTokens.removeForInvite(found.id);
      await record(input.scope, {
        actorUserId: input.actorUserId,
        action: 'delete',
        entityType: 'core.invite',
        entityId: found.id,
        details: { change: 'cancel' },
      });
    });

  const listInvites: InvitesService['listInvites'] = (acting) =>
    unitOfWork.tenant(acting.scope, async () => {
      await actorIn(acting, 'members:view');
      const now = nowIso();
      return (await invites.list())
        .filter((invite) => invite.status === 'pending')
        .map((invite) => summaryOf(invite, now));
    });

  /** Where a token leads, or the one answer for a token that leads nowhere. */
  const pointerOf = async (token: string) => {
    const tokenHash = tokenCodec.hash(token);
    const pointer = await unitOfWork.system(() => inviteTokens.find(tokenHash));
    if (!pointer) throw invalid();
    return {
      tokenHash,
      inviteId: pointer.inviteId,
      scope: { tenantId: pointer.tenantId, businessId: pointer.businessId },
    };
  };

  const previewInvite: InvitesService['previewInvite'] = async (input) => {
    const { tokenHash, inviteId, scope } = await pointerOf(input.token);
    const found = await unitOfWork.tenant(scope, async () => {
      // The pointer only said where to look. The invite decides.
      const invite = await invites.findById(inviteId);
      const verdict = judgeInvite(invite, { tokenHash, now: nowIso() });
      if (verdict.outcome === 'expired') throw expired();
      if (verdict.outcome !== 'acceptable' || !invite) throw invalid();
      const role = await roles.findById(invite.roleId);
      if (!role) throw invalid();
      return { invite, role };
    });
    return {
      businessName: await businesses.nameOf(scope).catch(() => null),
      role: { id: found.role.id, name: found.role.name },
      kind: found.invite.identifier.kind,
      destination: maskIdentifier(found.invite.identifier),
      expiresAt: found.invite.expiresAt,
    };
  };

  const acceptInvite: InvitesService['acceptInvite'] = async (input) => {
    const user = await unitOfWork.system(() => users.findById(input.userId));
    if (!user || !canSignIn(user)) throw denied();
    const { tokenHash, inviteId, scope } = await pointerOf(input.token);

    return unitOfWork.tenant(scope, async () => {
      const invite = await invites.findById(inviteId);
      const verdict = judgeInvite(invite, { tokenHash, now: nowIso(), user });
      if (verdict.outcome === 'expired') throw expired();
      if (verdict.outcome === 'not_for_you' && invite) {
        throw identityFailure(
          IDENTITY_ERRORS.INVITE_NOT_FOR_YOU,
          'This invitation was sent to another phone number or email. Sign in with it, or verify it on your account, then try again.',
          { kind: invite.identifier.kind },
          'forbidden',
        );
      }
      if (verdict.outcome !== 'acceptable' || !invite) throw invalid();

      // Used up first, by version: of two people pressing "accept" at the
      // same moment, the second finds the invite already changed.
      let used: Invite;
      try {
        used = await invites.update({
          ...invite,
          status: 'accepted',
          acceptedBy: user.id,
          acceptedAt: nowIso(),
        });
      } catch (error) {
        if (
          isDomainError(error) &&
          error.code === IDENTITY_ERRORS.CHANGED_MEANWHILE
        ) {
          throw invalid();
        }
        throw error;
      }
      await inviteTokens.removeForInvite(used.id);

      // An invite is only as good as the member who sent it: they must
      // still be able to add this person, with this role and these branches,
      // today.
      let role;
      try {
        const sender = await actorIn(
          { scope, actorUserId: used.invitedBy },
          'members:invite',
        );
        role = await assignableRole(used.roleId, sender.granted);
        mustBeWithinBranches(sender, used.branchIds);
      } catch (error) {
        if (isDomainError(error)) throw invalid();
        throw error;
      }

      const membership = await admit(scope, {
        userId: user.id,
        role,
        branchIds: used.branchIds,
        recordedAs: user.id,
        inviteId: used.id,
      });
      await record(scope, {
        actorUserId: user.id,
        action: 'update',
        entityType: 'core.invite',
        entityId: used.id,
        details: { change: 'accept', userId: user.id },
      });
      return membership;
    });
  };

  return {
    inviteMember,
    resendInvite,
    cancelInvite,
    listInvites,
    previewInvite,
    acceptInvite,
  };
};
