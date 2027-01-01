import {
  SYSTEM_ROLE_KEYS,
  type SystemRoleKey,
} from '@hk/contracts/permissions';
import type { ProductKey } from '@hk/contracts/product-manifest';
import {
  IDENTITY_ERRORS,
  NO_PASSWORD_ATTEMPTS,
  isInviteExpired,
  sameIdentifier,
  type Attempts,
  type Invite,
  type MemberPin,
  type Membership,
  type Role,
  type StepUpSubject,
} from '@hk/core/identity/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  AccessAudit,
  AccessAuditEvent,
  AccessUnitOfWork,
  BusinessScope,
  DirectoryEntry,
  InvitePointer,
  InviteRepository,
  InviteTokenDirectory,
  MemberSessions,
  MembershipDirectory,
  MembershipRepository,
  PinRepository,
  ProductEntitlements,
  RoleRepository,
  StepUpAttemptsRepository,
} from './ports';

/**
 * In-memory access storage, for tests and local tools.
 *
 * It keeps the same wall the database does. Roles and memberships can be
 * and invites can be reached only inside `unitOfWork.tenant`, and only those
 * of that business; the two directories can be read only inside
 * `unitOfWork.system`. Code that
 * reaches across, which row-level security would stop on the server, fails
 * here too.
 */

const keyOf = (scope: BusinessScope): string =>
  `${scope.tenantId}/${scope.businessId}`;

const stale = (): DomainError =>
  new DomainError(
    IDENTITY_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
    { kind: 'conflict' },
  );

const outside = (what: string): DomainError =>
  new DomainError(
    'TRANSACTION_MISSING',
    `${what} was used in the wrong place.`,
    {
      kind: 'invariant',
    },
  );

interface State {
  roles: Record<string, Role[]>;
  memberships: Record<string, Membership[]>;
  directory: DirectoryEntry[];
  invites: Record<string, Invite[]>;
  pointers: InvitePointer[];
  pins: Record<string, MemberPin[]>;
  attempts: Record<string, Record<string, Attempts>>;
}

export interface InMemoryAccessStore {
  roles: RoleRepository;
  memberships: MembershipRepository;
  directory: MembershipDirectory;
  invites: InviteRepository;
  inviteTokens: InviteTokenDirectory;
  pins: PinRepository;
  stepUpAttempts: StepUpAttemptsRepository;
  unitOfWork: AccessUnitOfWork;
}

export const createInMemoryAccessStore = (): InMemoryAccessStore => {
  let state: State = {
    roles: {},
    memberships: {},
    directory: [],
    invites: {},
    pointers: [],
    pins: {},
    attempts: {},
  };
  /** Where the running code is: a business, outside any, or nowhere. */
  let place:
    { kind: 'tenant'; scope: BusinessScope } | { kind: 'system' } | null = null;

  const scopeKey = (what: string): string => {
    if (place?.kind !== 'tenant') throw outside(what);
    return keyOf(place.scope);
  };
  const inSystem = (what: string): void => {
    if (place?.kind !== 'system') throw outside(what);
  };
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const rolesOf = (what: string): Role[] =>
    (state.roles[scopeKey(what)] ??= []);
  const membersOf = (what: string): Membership[] =>
    (state.memberships[scopeKey(what)] ??= []);

  const systemOrder = (role: Role): number =>
    role.key === null
      ? SYSTEM_ROLE_KEYS.length
      : SYSTEM_ROLE_KEYS.indexOf(role.key);

  const roles: RoleRepository = {
    list: async () =>
      copy(
        [...rolesOf('roles.list')].sort(
          (a, b) =>
            systemOrder(a) - systemOrder(b) ||
            (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1),
        ),
      ),
    findById: async (roleId) =>
      copy(
        rolesOf('roles.findById').find((role) => role.id === roleId) ?? null,
      ),
    findByKey: async (key: SystemRoleKey) =>
      copy(rolesOf('roles.findByKey').find((role) => role.key === key) ?? null),
    create: async (role) => {
      rolesOf('roles.create').push(copy(role));
    },
    update: async (role) => {
      const all = rolesOf('roles.update');
      const index = all.findIndex((item) => item.id === role.id);
      if (index < 0 || all[index]?.version !== role.version) throw stale();
      const next = { ...copy(role), version: role.version + 1 };
      all[index] = next;
      return copy(next);
    },
    remove: async (roleId) => {
      const all = rolesOf('roles.remove');
      const index = all.findIndex((item) => item.id === roleId);
      if (index < 0) return false;
      all.splice(index, 1);
      return true;
    },
  };

  const memberships: MembershipRepository = {
    findById: async (membershipId) =>
      copy(
        membersOf('memberships.findById').find(
          (item) => item.id === membershipId,
        ) ?? null,
      ),
    findByUser: async (userId) =>
      copy(
        membersOf('memberships.findByUser').find(
          (item) => item.userId === userId,
        ) ?? null,
      ),
    list: async () =>
      copy(
        [...membersOf('memberships.list')].sort((a, b) =>
          a.joinedAt === b.joinedAt
            ? a.id < b.id
              ? -1
              : 1
            : a.joinedAt < b.joinedAt
              ? -1
              : 1,
        ),
      ),
    countWithRole: async (roleId) =>
      membersOf('memberships.countWithRole').filter(
        (item) => item.roleId === roleId && item.status !== 'removed',
      ).length,
    create: async (membership) => {
      const all = membersOf('memberships.create');
      if (all.some((item) => item.userId === membership.userId)) {
        throw new DomainError(
          IDENTITY_ERRORS.MEMBER_EXISTS,
          'This person is already a member of the business.',
          { kind: 'conflict' },
        );
      }
      all.push(copy(membership));
    },
    update: async (membership) => {
      const all = membersOf('memberships.update');
      const index = all.findIndex((item) => item.id === membership.id);
      if (index < 0 || all[index]?.version !== membership.version) {
        throw stale();
      }
      const next = { ...copy(membership), version: membership.version + 1 };
      all[index] = next;
      return copy(next);
    },
  };

  const directory: MembershipDirectory = {
    set: async (entry) => {
      // Written with the membership it mirrors, so inside the business.
      const key = scopeKey('directory.set');
      if (keyOf(entry) !== key) throw outside('directory.set');
      state.directory = [
        ...state.directory.filter(
          (item) =>
            !(
              item.userId === entry.userId &&
              item.businessId === entry.businessId
            ),
        ),
        copy(entry),
      ];
    },
    find: async (userId, businessId) => {
      inSystem('directory.find');
      return copy(
        state.directory.find(
          (item) => item.userId === userId && item.businessId === businessId,
        ) ?? null,
      );
    },
    listActive: async (userId) => {
      inSystem('directory.listActive');
      return copy(
        state.directory
          .filter((item) => item.userId === userId && item.active)
          .sort((a, b) => (a.businessId < b.businessId ? -1 : 1)),
      );
    },
    requiresStrongFactor: async (userId) => {
      inSystem('directory.requiresStrongFactor');
      return state.directory.some(
        (item) =>
          item.userId === userId && item.active && item.strongFactorRequired,
      );
    },
    listBusinesses: async ({ afterBusinessId, limit }) => {
      inSystem('directory.listBusinesses');
      const seen = new Map<string, { tenantId: string; businessId: string }>();
      for (const item of state.directory) {
        seen.set(item.businessId, {
          tenantId: item.tenantId,
          businessId: item.businessId,
        });
      }
      return [...seen.values()]
        .filter(
          (item) =>
            afterBusinessId === undefined ||
            afterBusinessId === null ||
            item.businessId > afterBusinessId,
        )
        .sort((a, b) => (a.businessId < b.businessId ? -1 : 1))
        .slice(0, limit);
    },
  };

  const invitesOf = (what: string): Invite[] =>
    (state.invites[scopeKey(what)] ??= []);

  const invites: InviteRepository = {
    create: async (invite) => {
      const all = invitesOf('invites.create');
      if (
        invite.status === 'pending' &&
        all.some(
          (item) =>
            item.status === 'pending' &&
            sameIdentifier(item.identifier, invite.identifier),
        )
      ) {
        throw new DomainError(
          IDENTITY_ERRORS.INVITE_EXISTS,
          'An invite to this phone number or email is already waiting.',
          { kind: 'conflict' },
        );
      }
      all.push(copy(invite));
    },
    findById: async (inviteId) =>
      copy(
        invitesOf('invites.findById').find((item) => item.id === inviteId) ??
          null,
      ),
    findPendingFor: async (identifier) =>
      copy(
        invitesOf('invites.findPendingFor').find(
          (item) =>
            item.status === 'pending' &&
            sameIdentifier(item.identifier, identifier),
        ) ?? null,
      ),
    list: async () =>
      copy(
        [...invitesOf('invites.list')].sort((a, b) =>
          a.createdAt === b.createdAt
            ? a.id < b.id
              ? 1
              : -1
            : a.createdAt < b.createdAt
              ? 1
              : -1,
        ),
      ),
    countWaiting: async (now) =>
      invitesOf('invites.countWaiting').filter(
        (item) => item.status === 'pending' && !isInviteExpired(item, now),
      ).length,
    countCreatedSince: async (since) =>
      invitesOf('invites.countCreatedSince').filter(
        (item) => Date.parse(item.createdAt) >= Date.parse(since),
      ).length,
    update: async (invite) => {
      const all = invitesOf('invites.update');
      const index = all.findIndex((item) => item.id === invite.id);
      if (index < 0 || all[index]?.version !== invite.version) throw stale();
      const next = { ...copy(invite), version: invite.version + 1 };
      all[index] = next;
      return copy(next);
    },
  };

  const inviteTokens: InviteTokenDirectory = {
    put: async (pointer) => {
      // Written with the invite it points to, so inside the business.
      const key = scopeKey('inviteTokens.put');
      if (keyOf(pointer) !== key) throw outside('inviteTokens.put');
      const others = state.pointers.filter(
        (item) => item.inviteId !== pointer.inviteId,
      );
      // One token leads to one invite, as the primary key says on the server.
      if (others.some((item) => item.tokenHash === pointer.tokenHash)) {
        throw new DomainError(
          'INVITE_TOKEN_TAKEN',
          'This token already leads to another invite.',
          { kind: 'invariant' },
        );
      }
      state.pointers = [...others, copy(pointer)];
    },
    removeForInvite: async (inviteId) => {
      const key = scopeKey('inviteTokens.removeForInvite');
      state.pointers = state.pointers.filter(
        (item) => !(item.inviteId === inviteId && keyOf(item) === key),
      );
    },
    find: async (tokenHash) => {
      inSystem('inviteTokens.find');
      return copy(
        state.pointers.find((item) => item.tokenHash === tokenHash) ?? null,
      );
    },
  };

  const pinsOf = (what: string): MemberPin[] =>
    (state.pins[scopeKey(what)] ??= []);

  const pins: PinRepository = {
    findByMembership: async (membershipId) =>
      copy(
        pinsOf('pins.findByMembership').find(
          (item) => item.membershipId === membershipId,
        ) ?? null,
      ),
    membershipsWithPin: async () =>
      pinsOf('pins.membershipsWithPin')
        .map((item) => item.membershipId)
        .sort(),
    save: async (pin) => {
      const all = pinsOf('pins.save');
      const index = all.findIndex(
        (item) => item.membershipId === pin.membershipId,
      );
      if (index < 0) all.push(copy(pin));
      else all[index] = copy(pin);
    },
    remove: async (membershipId) => {
      const all = pinsOf('pins.remove');
      const index = all.findIndex((item) => item.membershipId === membershipId);
      if (index < 0) return false;
      all.splice(index, 1);
      return true;
    },
  };

  const attemptsOf = (what: string): Record<string, Attempts> =>
    (state.attempts[scopeKey(what)] ??= {});
  const subjectKey = (subject: StepUpSubject): string =>
    `${subject.kind}/${subject.id}`;

  const stepUpAttempts: StepUpAttemptsRepository = {
    read: async (subject) =>
      copy(
        attemptsOf('stepUpAttempts.read')[subjectKey(subject)] ??
          NO_PASSWORD_ATTEMPTS,
      ),
    save: async (subject, attempts) => {
      attemptsOf('stepUpAttempts.save')[subjectKey(subject)] = copy(attempts);
    },
    clear: async (subject) => {
      delete attemptsOf('stepUpAttempts.clear')[subjectKey(subject)];
    },
  };

  const run = async <T>(
    next: NonNullable<typeof place>,
    action: () => Promise<T>,
  ): Promise<T> => {
    if (place) {
      const same =
        place.kind === next.kind &&
        (place.kind === 'system' ||
          (next.kind === 'tenant' && keyOf(place.scope) === keyOf(next.scope)));
      if (!same) {
        throw new DomainError(
          'TRANSACTION_KIND_MISMATCH',
          'A unit of work for another place is already open.',
          { kind: 'invariant' },
        );
      }
      // Joins the unit of work already open.
      return action();
    }
    const before = copy(state);
    place = next;
    try {
      return await action();
    } catch (error) {
      // Like a transaction: nothing the failed action did remains.
      state = before;
      throw error;
    } finally {
      place = null;
    }
  };

  return {
    roles,
    memberships,
    directory,
    invites,
    inviteTokens,
    pins,
    stepUpAttempts,
    unitOfWork: {
      tenant: (scope, action) => run({ kind: 'tenant', scope }, action),
      system: (action) => run({ kind: 'system' }, action),
    },
  };
};

/** Product entitlements fixed in advance, FOR TESTS: the same products for every business unless set. */
export const createFixedEntitlements = (
  products: readonly ProductKey[],
): ProductEntitlements & {
  set(scope: BusinessScope, products: readonly ProductKey[]): void;
} => {
  const perBusiness = new Map<string, readonly ProductKey[]>();
  return {
    set: (scope, enabled) => {
      perBusiness.set(keyOf(scope), enabled);
    },
    enabledProducts: async (scope) => [
      ...(perBusiness.get(keyOf(scope)) ?? products),
    ],
  };
};

/** An audit sink that remembers what it was given, FOR TESTS. */
export const createRecordingAccessAudit = (): AccessAudit & {
  events: (AccessAuditEvent & { scope: BusinessScope })[];
} => {
  const events: (AccessAuditEvent & { scope: BusinessScope })[] = [];
  return {
    events,
    record: async (scope, event) => {
      events.push({ ...event, scope });
    },
  };
};

/**
 * MemberSessions that remembers whom it was asked to sign out (ADR 0094),
 * for tests. `endWhereNoStrongFactor` asks `lacking` who has neither a
 * passkey nor the authenticator: nobody, unless a test says otherwise.
 */
export const createRecordingMemberSessions = (
  lacking: (userId: string) => boolean = () => false,
): MemberSessions & {
  ended: {
    userId: string;
    reason: 'role_changed' | 'strong_factor_required';
  }[];
} => {
  const ended: {
    userId: string;
    reason: 'role_changed' | 'strong_factor_required';
  }[] = [];
  return {
    ended,
    endAll: async (userIds) => {
      for (const userId of userIds)
        ended.push({ userId, reason: 'role_changed' });
    },
    endWhereNoStrongFactor: async (userIds) => {
      for (const userId of userIds) {
        if (lacking(userId)) {
          ended.push({ userId, reason: 'strong_factor_required' });
        }
      }
    },
  };
};
