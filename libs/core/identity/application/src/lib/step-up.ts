import { isPermission } from '@hk/contracts/permissions';
import {
  IDENTITY_ERRORS,
  canEnterBranch,
  credentialsAreStale,
  isPinFormat,
  judgePinAttempt,
  parseDeviceId,
  parseNewPin,
  permissionsHeld,
  pinAttemptsLeft,
  signedInRecently,
  type MemberPin,
  type Membership,
  type StepUpApproval,
  type StepUpSubject,
} from '@hk/core/identity/domain';
import type { Clock, DomainError } from '@hk/platform/universal';
import { denied } from './access-core';
import { identityFailure } from './otp-flow';
import type {
  AccessAudit,
  AccessUnitOfWork,
  BusinessScope,
  MembershipRepository,
  PasswordHasher,
  PinRepository,
  ProductEntitlements,
  RoleRepository,
  StepUpAttemptsRepository,
  UserRepository,
} from './ports';

/**
 * Approval PINs, and approving on someone else's device ("step-up").
 *
 * Setting a PIN needs the server. Approving does not: a till that is
 * offline still has to be able to get a manager's yes, so `approve`,
 * `listApprovers` and `pinStatus` run on the device against its local copy
 * of the business's members, roles and PIN hashes.
 */
export const STEP_UP_USE_CASES = {
  setPin: { name: 'core.identity.set_pin', offline: false },
  removePin: { name: 'core.identity.remove_pin', offline: false },
  pinStatus: { name: 'core.identity.pin_status', offline: true },
  listApprovers: { name: 'core.identity.list_approvers', offline: true },
  approve: { name: 'core.identity.approve_step_up', offline: true },
} as const;

export interface PinStatus {
  isSet: boolean;
  /** How many times the PIN has been set, or 0. */
  version: number;
  setAt: string | null;
}

/** Someone who could approve, for the list the device shows. */
export interface Approver {
  userId: string;
  membershipId: string;
  /** The person's name, or null when it is not known on this device. */
  name: string | null;
}

export interface StepUpOptions {
  users: UserRepository;
  roles: RoleRepository;
  memberships: MembershipRepository;
  pins: PinRepository;
  stepUpAttempts: StepUpAttemptsRepository;
  unitOfWork: AccessUnitOfWork;
  entitlements: ProductEntitlements;
  /** Optional: where PIN changes, approvals and lockouts are recorded. */
  audit?: AccessAudit;
  /**
   * Hashes PINs with an algorithm made to be slow: a six-digit PIN has only
   * a million possibilities. Argon2id on the server.
   */
  pinHasher: PasswordHasher;
  clock: Clock;
}

export interface StepUpService {
  /**
   * Sets the caller's own approval PIN for one business. Nobody sets
   * another person's. It needs proof that it is really them: the current
   * PIN, or a sign-in in the last ten minutes.
   */
  setPin(input: {
    scope: BusinessScope;
    userId: string;
    pin: string;
    /** The PIN being replaced. Not needed after a fresh sign-in. */
    currentPin?: string;
    /** When the session making this request signed in. */
    signedInAt: string;
  }): Promise<PinStatus>;
  /** Removes the caller's own PIN. They can no longer approve until they set one. */
  removePin(input: { scope: BusinessScope; userId: string }): Promise<void>;
  pinStatus(input: {
    scope: BusinessScope;
    userId: string;
  }): Promise<PinStatus>;
  /**
   * The members who could approve `permission` here: active, holding it,
   * allowed in the branch, and with a PIN. The person asking is left out.
   */
  listApprovers(input: {
    scope: BusinessScope;
    requestedBy: string;
    permission: string;
    branchId?: string | null;
  }): Promise<Approver[]>;
  /**
   * Checks an approver's PIN on the requester's device, and returns the
   * approval. Wrong PINs are counted for the device and for the approver;
   * five lock both for fifteen minutes.
   */
  approve(input: {
    scope: BusinessScope;
    /** The person signed in on the device. */
    requestedBy: string;
    deviceId: string;
    approverUserId: string;
    pin: string;
    /** What needs approving: a permission the requester lacks. */
    permission: string;
    branchId?: string | null;
    /**
     * On a device working offline: when it last received the business's
     * members and PINs. Left out on the server.
     */
    credentialsSyncedAt?: string;
  }): Promise<StepUpApproval>;
}

const notAllowed = (): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.STEP_UP_NOT_ALLOWED,
    'This person cannot approve this here.',
    undefined,
    'forbidden',
  );

const wrongPin = (attemptsLeft: number): DomainError =>
  identityFailure(IDENTITY_ERRORS.PIN_INVALID, 'That PIN is not right.', {
    attemptsLeft,
  });

const locked = (retryAfterSeconds: number): DomainError =>
  identityFailure(
    IDENTITY_ERRORS.PIN_LOCKED,
    'Too many wrong PINs. Try again later.',
    { retryAfterSeconds },
    'conflict',
  );

/**
 * What is hashed: the PIN tied to the membership it belongs to, so a hash
 * copied onto another member's row matches nothing.
 */
const bound = (membershipId: string, pin: string): string =>
  `${membershipId}:${pin}`;

/**
 * A PIN counts only if it was set during the membership as it stands. One
 * left over from before the person was removed and added again is dead.
 */
const livePin = (
  pin: MemberPin | null,
  membership: Membership,
): MemberPin | null =>
  pin && Date.parse(pin.setAt) >= Date.parse(membership.joinedAt) ? pin : null;

type PinCheck =
  | { outcome: 'right' }
  | { outcome: 'wrong'; attemptsLeft: number }
  | { outcome: 'locked'; retryAfterSeconds: number };

export const createStepUp = (options: StepUpOptions): StepUpService => {
  const {
    users,
    roles,
    memberships,
    pins,
    stepUpAttempts,
    unitOfWork,
    entitlements,
    audit,
    pinHasher,
    clock,
  } = options;

  const nowIso = (): string => clock.now().toISOString();

  /**
   * Counts an attempt, checks the PIN, and clears the count when it is
   * right. Three steps, on purpose:
   *
   * 1. The attempt is counted in a unit of work that commits, BEFORE the
   *    PIN is looked at. A count made after the check, or rolled back with
   *    the error, would let a PIN be guessed without limit.
   * 2. The slow hash is computed outside any unit of work.
   * 3. A right PIN clears the counts and runs `onRight`, together.
   */
  const checkPin = async (
    scope: BusinessScope,
    stored: MemberPin,
    pin: string,
    subjects: readonly StepUpSubject[],
    onRight: () => Promise<void>,
    onLocked: () => Promise<void>,
  ): Promise<PinCheck> => {
    const now = clock.now();
    const counted = await unitOfWork.tenant(scope, async () => {
      // Always read in the order given, so two checks never wait on each
      // other's counts crosswise.
      const verdicts = [];
      for (const subject of subjects) {
        verdicts.push(judgePinAttempt(await stepUpAttempts.read(subject), now));
      }
      let wait = 0;
      for (const verdict of verdicts) {
        if (!verdict.allowed) wait = Math.max(wait, verdict.retryAfterSeconds);
      }
      if (wait > 0) return { allowed: false as const, wait };
      let left = Number.POSITIVE_INFINITY;
      for (const [index, subject] of subjects.entries()) {
        const verdict = verdicts[index];
        if (verdict?.allowed) {
          await stepUpAttempts.save(subject, verdict.next);
          left = Math.min(left, pinAttemptsLeft(verdict.next));
        }
      }
      return { allowed: true as const, left };
    });
    if (!counted.allowed) {
      return { outcome: 'locked', retryAfterSeconds: counted.wait };
    }

    const right =
      isPinFormat(pin) &&
      (await pinHasher.verify(bound(stored.membershipId, pin), stored.hash));
    if (!right) {
      if (counted.left === 0) await unitOfWork.tenant(scope, onLocked);
      return { outcome: 'wrong', attemptsLeft: counted.left };
    }
    await unitOfWork.tenant(scope, async () => {
      for (const subject of subjects) await stepUpAttempts.clear(subject);
      await onRight();
    });
    return { outcome: 'right' };
  };

  /** The caller's active membership, or the one answer for anyone else. */
  const ownMembership = async (userId: string): Promise<Membership> => {
    const membership = await memberships.findByUser(userId);
    if (!membership || membership.status !== 'active') throw denied();
    return membership;
  };

  const statusOf = (pin: MemberPin | null): PinStatus => ({
    isSet: pin !== null,
    version: pin?.version ?? 0,
    setAt: pin?.setAt ?? null,
  });

  const setPin: StepUpService['setPin'] = async (input) => {
    const parsed = parseNewPin(input.pin);
    if (!parsed.ok) throw parsed.error;
    const { scope, userId } = input;
    const memberSubject = (membership: Membership): StepUpSubject => ({
      kind: 'member',
      id: membership.id,
    });

    const { membership, existing } = await unitOfWork.tenant(
      scope,
      async () => {
        const own = await ownMembership(userId);
        return {
          membership: own,
          existing: livePin(await pins.findByMembership(own.id), own),
        };
      },
    );

    // Proof that it is really them: the current PIN, or a fresh sign-in.
    if (existing && input.currentPin !== undefined) {
      const check = await checkPin(
        scope,
        existing,
        input.currentPin,
        [memberSubject(membership)],
        async () => undefined,
        async () => undefined,
      );
      if (check.outcome === 'locked') throw locked(check.retryAfterSeconds);
      if (check.outcome === 'wrong') throw wrongPin(check.attemptsLeft);
    } else if (!signedInRecently(input.signedInAt, nowIso())) {
      throw identityFailure(
        IDENTITY_ERRORS.PIN_PROOF_REQUIRED,
        'Enter your current PIN, or sign in again, to set a PIN.',
        undefined,
        'forbidden',
      );
    }

    const hash = await pinHasher.hash(bound(membership.id, parsed.value));
    return unitOfWork.tenant(scope, async () => {
      // Read again: the slow hash took a moment, and things may have moved.
      const own = await ownMembership(userId);
      const before = await pins.findByMembership(own.id);
      const pin: MemberPin = {
        membershipId: own.id,
        hash,
        version: (before?.version ?? 0) + 1,
        setAt: nowIso(),
      };
      await pins.save(pin);
      await stepUpAttempts.clear(memberSubject(own));
      await audit?.record(scope, {
        actorUserId: userId,
        action: before ? 'update' : 'create',
        entityType: 'core.member_pin',
        entityId: own.id,
        // Never the PIN or its hash.
        details: { version: pin.version },
      });
      return statusOf(pin);
    });
  };

  const removePin: StepUpService['removePin'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      const own = await ownMembership(input.userId);
      if (!(await pins.remove(own.id))) return;
      await audit?.record(input.scope, {
        actorUserId: input.userId,
        action: 'delete',
        entityType: 'core.member_pin',
        entityId: own.id,
        details: {},
      });
    });

  const pinStatus: StepUpService['pinStatus'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      const own = await ownMembership(input.userId);
      return statusOf(livePin(await pins.findByMembership(own.id), own));
    });

  /**
   * Whether a member could approve `permission` in `branchId`, PIN aside.
   * Runs inside the business's unit of work.
   */
  const couldApprove = async (
    scope: BusinessScope,
    membership: Membership,
    permission: string,
    branchId: string | null,
  ): Promise<boolean> => {
    if (membership.status !== 'active') return false;
    if (branchId !== null && !canEnterBranch(membership, branchId)) {
      return false;
    }
    const role = await roles.findById(membership.roleId);
    if (!role) return false;
    return permissionsHeld(
      role,
      await entitlements.enabledProducts(scope),
    ).some((held) => held === permission);
  };

  const listApprovers: StepUpService['listApprovers'] = async (input) => {
    if (!isPermission(input.permission)) return [];
    const branchId = input.branchId ?? null;
    const found = await unitOfWork.tenant(input.scope, async () => {
      await ownMembership(input.requestedBy);
      const withPin = new Set(await pins.membershipsWithPin());
      const able: Membership[] = [];
      for (const membership of await memberships.list()) {
        if (
          membership.userId !== input.requestedBy &&
          withPin.has(membership.id) &&
          (await couldApprove(
            input.scope,
            membership,
            input.permission,
            branchId,
          )) &&
          livePin(await pins.findByMembership(membership.id), membership)
        ) {
          able.push(membership);
        }
      }
      return able;
    });
    // Names belong to people, not to the business: read outside it.
    const names = await unitOfWork.system(async () => {
      const byId = new Map<string, string | null>();
      for (const membership of found) {
        byId.set(
          membership.userId,
          (await users.findById(membership.userId))?.name ?? null,
        );
      }
      return byId;
    });
    return found.map((membership) => ({
      userId: membership.userId,
      membershipId: membership.id,
      name: names.get(membership.userId) ?? null,
    }));
  };

  const approve: StepUpService['approve'] = async (input) => {
    const device = parseDeviceId(input.deviceId);
    if (!device.ok) throw device.error;
    const { scope, requestedBy, approverUserId, permission } = input;
    const branchId = input.branchId ?? null;
    if (
      input.credentialsSyncedAt !== undefined &&
      credentialsAreStale(input.credentialsSyncedAt, nowIso())
    ) {
      throw identityFailure(
        IDENTITY_ERRORS.PIN_STALE,
        'This device has been offline too long to approve. Connect it, then try again.',
        undefined,
        'conflict',
      );
    }

    const eligible = await unitOfWork.tenant(scope, async () => {
      await ownMembership(requestedBy);
      // An approval comes from someone else.
      if (approverUserId === requestedBy || !isPermission(permission)) {
        return null;
      }
      const membership = await memberships.findByUser(approverUserId);
      if (
        !membership ||
        !(await couldApprove(scope, membership, permission, branchId))
      ) {
        return null;
      }
      const pin = livePin(
        await pins.findByMembership(membership.id),
        membership,
      );
      return pin ? { membership, pin } : null;
    });
    if (!eligible) throw notAllowed();
    const { membership, pin } = eligible;

    const approval: StepUpApproval = {
      approverUserId,
      approverMembershipId: membership.id,
      requestedBy,
      permission,
      branchId,
      deviceId: device.value,
      approvedAt: nowIso(),
    };
    const trail = { permission, branchId, deviceId: device.value, requestedBy };

    const check = await checkPin(
      scope,
      pin,
      input.pin,
      // The device first, then the approver: always in this order.
      [
        { kind: 'device', id: device.value },
        { kind: 'member', id: membership.id },
      ],
      async () => {
        await audit?.record(scope, {
          actorUserId: approverUserId,
          action: 'create',
          entityType: 'core.step_up',
          entityId: membership.id,
          details: { change: 'approve', ...trail },
        });
      },
      async () => {
        // Recorded as the requester's doing: it happened on their device,
        // and the approver may not have been there at all.
        await audit?.record(scope, {
          actorUserId: requestedBy,
          action: 'update',
          entityType: 'core.step_up',
          entityId: membership.id,
          details: { change: 'locked', ...trail },
        });
      },
    );
    if (check.outcome === 'locked') throw locked(check.retryAfterSeconds);
    if (check.outcome === 'wrong') throw wrongPin(check.attemptsLeft);
    return approval;
  };

  return { setPin, removePin, pinStatus, listApprovers, approve };
};
