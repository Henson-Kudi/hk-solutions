import { NO_PASSWORD_ATTEMPTS, type Attempts } from '@hk/core/identity/domain';
import {
  HK_ADMIN_ROLE_KEY,
  isInviteOpen,
  staffRoleNameKey,
  type StaffMember,
  type StaffRole,
} from '@hk/core/staff/domain';
import type {
  PlatformTrail,
  PlatformTrailEvent,
  StaffAuthenticator,
  StaffInviteRepository,
  StaffPendingSignIn,
  StaffRepository,
  StaffRoleRepository,
  StaffSecretRepository,
  StaffSession,
  StaffSessionRepository,
  StaffUnitOfWork,
  StoredStaffInvite,
} from './ports';

/**
 * Staff storage in memory, for tests and for running without a database.
 * Every value is copied in and out, as a database would.
 */
// JSON, not structuredClone: this runs on Hermes too, and every value is plain data.
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export interface InMemoryStaffStore {
  staff: StaffRepository;
  roles: StaffRoleRepository;
  invites: StaffInviteRepository;
  secrets: StaffSecretRepository;
  sessions: StaffSessionRepository;
  unitOfWork: StaffUnitOfWork;
}

export const createInMemoryStaffStore = (): InMemoryStaffStore => {
  const members = new Map<string, StaffMember>();
  const roleRows = new Map<string, StaffRole>();
  const inviteRows = new Map<string, StoredStaffInvite>();
  const authenticators = new Map<string, StaffAuthenticator>();
  const backupCodes = new Map<
    string,
    { hash: string; usedAt: string | null }[]
  >();
  const attemptRows = new Map<string, Attempts>();
  const pendings = new Map<string, StaffPendingSignIn>();
  const sessionRows = new Map<string, StaffSession>();
  // One transaction at a time: what a database's lock would give.
  let queue: Promise<unknown> = Promise.resolve();

  const staff: StaffRepository = {
    findById: async (id) => copy(members.get(id) ?? null),
    findByEmail: async (email) =>
      copy(
        [...members.values()].find(
          (member) => member.email === email && member.status !== 'removed',
        ) ?? null,
      ),
    list: async () =>
      copy([...members.values()].sort((a, b) => (a.name < b.name ? -1 : 1))),
    countAll: async () => members.size,
    countActiveWithRole: async (roleId) =>
      [...members.values()].filter(
        (member) => member.roleId === roleId && member.status === 'active',
      ).length,
    insert: async (member) => {
      if (
        members.has(member.id) ||
        [...members.values()].some(
          (other) => other.email === member.email && other.status !== 'removed',
        )
      ) {
        throw new Error('A staff member with this id or email exists.');
      }
      members.set(member.id, copy(member));
    },
    save: async (member) => {
      if (!members.has(member.id)) throw new Error('No such staff member.');
      members.set(member.id, copy(member));
    },
    lockDirectory: async () => undefined,
  };

  const roles: StaffRoleRepository = {
    list: async () =>
      copy(
        [...roleRows.values()].sort((a, b) =>
          a.key === HK_ADMIN_ROLE_KEY
            ? -1
            : b.key === HK_ADMIN_ROLE_KEY
              ? 1
              : a.name < b.name
                ? -1
                : 1,
        ),
      ),
    findById: async (id) => copy(roleRows.get(id) ?? null),
    findByKey: async (key) =>
      copy([...roleRows.values()].find((role) => role.key === key) ?? null),
    findByName: async (name) =>
      copy(
        [...roleRows.values()].find(
          (role) => staffRoleNameKey(role.name) === staffRoleNameKey(name),
        ) ?? null,
      ),
    insert: async (role) => {
      if (
        roleRows.has(role.id) ||
        [...roleRows.values()].some(
          (other) =>
            staffRoleNameKey(other.name) === staffRoleNameKey(role.name) ||
            (role.key !== null && other.key === role.key),
        )
      ) {
        throw new Error('A role with this id, name or key exists.');
      }
      roleRows.set(role.id, copy(role));
    },
    save: async (role) => {
      if (!roleRows.has(role.id)) throw new Error('No such role.');
      roleRows.set(role.id, copy(role));
    },
    delete: async (id) => {
      roleRows.delete(id);
    },
    countUses: async (id, now) =>
      [...members.values()].filter(
        (member) => member.roleId === id && member.status !== 'removed',
      ).length +
      [...inviteRows.values()].filter(
        (invite) => invite.roleId === id && isInviteOpen(invite, new Date(now)),
      ).length,
  };

  const invites: StaffInviteRepository = {
    findById: async (id) => copy(inviteRows.get(id) ?? null),
    findByTokenHash: async (hash) =>
      copy(
        [...inviteRows.values()].find((invite) => invite.tokenHash === hash) ??
          null,
      ),
    listOpen: async (now) =>
      copy(
        [...inviteRows.values()]
          .filter((invite) => isInviteOpen(invite, new Date(now)))
          .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1)),
      ),
    findOpenByEmail: async (email, now) =>
      copy(
        [...inviteRows.values()].find(
          (invite) =>
            invite.email === email && isInviteOpen(invite, new Date(now)),
        ) ?? null,
      ),
    insert: async (invite) => {
      if (inviteRows.has(invite.id)) throw new Error('The invite exists.');
      inviteRows.set(invite.id, copy(invite));
    },
    save: async (invite) => {
      if (!inviteRows.has(invite.id)) throw new Error('No such invite.');
      inviteRows.set(invite.id, copy(invite));
    },
  };

  const secrets: StaffSecretRepository = {
    findAuthenticator: async (staffId) =>
      copy(authenticators.get(staffId) ?? null),
    saveAuthenticator: async (authenticator) => {
      authenticators.set(authenticator.staffId, copy(authenticator));
    },
    replaceBackupCodes: async (staffId, hashes) => {
      backupCodes.set(
        staffId,
        hashes.map((hash) => ({ hash, usedAt: null })),
      );
    },
    useBackupCode: async (staffId, hash, at) => {
      const code = (backupCodes.get(staffId) ?? []).find(
        (row) => row.hash === hash && row.usedAt === null,
      );
      if (!code) return false;
      code.usedAt = at;
      return true;
    },
    backupCodesLeft: async (staffId) =>
      (backupCodes.get(staffId) ?? []).filter((row) => row.usedAt === null)
        .length,
    attempts: async (staffId, kind) =>
      copy(attemptRows.get(`${staffId}|${kind}`) ?? NO_PASSWORD_ATTEMPTS),
    saveAttempts: async (staffId, kind, attempts) => {
      attemptRows.set(`${staffId}|${kind}`, copy(attempts));
    },
  };

  const sessions: StaffSessionRepository = {
    insertPendingSignIn: async (pending) => {
      pendings.set(pending.id, copy(pending));
    },
    findPendingSignIn: async (hash) =>
      copy(
        [...pendings.values()].find((pending) => pending.tokenHash === hash) ??
          null,
      ),
    savePendingSignIn: async (pending) => {
      pendings.set(pending.id, copy(pending));
    },
    insert: async (session) => {
      if (sessionRows.has(session.id)) throw new Error('The session exists.');
      sessionRows.set(session.id, copy(session));
    },
    save: async (session) => {
      sessionRows.set(session.id, copy(session));
    },
    findByAccessHash: async (hash) =>
      copy(
        [...sessionRows.values()].find(
          (session) => session.accessHash === hash,
        ) ?? null,
      ),
    findByRefreshHash: async (hash) =>
      copy(
        [...sessionRows.values()].find(
          (session) =>
            session.refreshHash === hash ||
            session.previousRefreshHash === hash,
        ) ?? null,
      ),
    endAll: async (staffId, reason, at) => {
      for (const session of sessionRows.values()) {
        if (session.staffId === staffId && session.endedAt === null) {
          session.endedAt = at;
          session.endReason = reason;
        }
      }
    },
  };

  const unitOfWork: StaffUnitOfWork = {
    run: <T>(work: () => Promise<T>): Promise<T> => {
      const next = queue.then(work, work);
      queue = next.catch(() => undefined);
      return next;
    },
  };

  return { staff, roles, invites, secrets, sessions, unitOfWork };
};

/** The platform trail in memory, FOR TESTS: what was recorded, in order. */
export const createRecordingPlatformTrail = (): PlatformTrail & {
  events: PlatformTrailEvent[];
} => {
  const events: PlatformTrailEvent[] = [];
  return {
    events,
    record: async (event) => {
      events.push(copy(event));
    },
  };
};
