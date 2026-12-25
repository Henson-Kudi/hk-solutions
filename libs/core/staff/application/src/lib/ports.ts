import type { Attempts, SealedSecret } from '@hk/core/identity/domain';
import type {
  StaffInvite,
  StaffMember,
  StaffRole,
} from '@hk/core/staff/domain';

/**
 * What HK's staff accounts need from storage and the server (ADR 0120).
 * The password hashing, the authenticator, the secret box and the tokens
 * are identity's own ports, used as they are: see `StaffOptions`.
 */

/** Who acts, as the admin gateway says. Checked again from storage. */
export interface StaffActor {
  staffId: string;
  permissions: readonly string[];
}

/** One transaction over the staff tables. Platform-wide: no tenant. */
export interface StaffUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export interface StaffRepository {
  findById(id: string): Promise<StaffMember | null>;
  /** The staff member with this email who is not removed. */
  findByEmail(email: string): Promise<StaffMember | null>;
  /** Everyone, removed included, by name. */
  list(): Promise<StaffMember[]>;
  /** Everyone ever made, removed included. */
  countAll(): Promise<number>;
  /** Active staff holding the role. */
  countActiveWithRole(roleId: string): Promise<number>;
  insert(member: StaffMember): Promise<void>;
  save(member: StaffMember): Promise<void>;
  /**
   * Waits for any other change to the staff list or its roles: taken first
   * by every change that could leave the platform without an
   * administrator, so two of them cannot both pass that check.
   */
  lockDirectory(): Promise<void>;
}

export interface StaffRoleRepository {
  /** By name, the administrator's first. */
  list(): Promise<StaffRole[]>;
  findById(id: string): Promise<StaffRole | null>;
  findByKey(key: string): Promise<StaffRole | null>;
  /** The role whose name compares equal (`staffRoleNameKey`). */
  findByName(name: string): Promise<StaffRole | null>;
  insert(role: StaffRole): Promise<void>;
  save(role: StaffRole): Promise<void>;
  delete(id: string): Promise<void>;
  /**
   * Staff who hold it, removed ones too (it is part of their record), and
   * open invitations that give it.
   */
  countUses(id: string, now: string): Promise<number>;
}

/** An invitation, and the authenticator secret chosen while taking it. */
export interface StoredStaffInvite extends StaffInvite {
  /** Sealed; set when the link is opened, replaced each time. */
  setupSecret: SealedSecret | null;
}

export interface StaffInviteRepository {
  findById(id: string): Promise<StoredStaffInvite | null>;
  findByTokenHash(hash: string): Promise<StoredStaffInvite | null>;
  /** Open invitations, newest first. */
  listOpen(now: string): Promise<StoredStaffInvite[]>;
  findOpenByEmail(
    email: string,
    now: string,
  ): Promise<StoredStaffInvite | null>;
  insert(invite: StoredStaffInvite): Promise<void>;
  save(invite: StoredStaffInvite): Promise<void>;
}

/** A staff member's authenticator: always on, from the first sign-in. */
export interface StaffAuthenticator {
  staffId: string;
  secret: SealedSecret;
  /** The last time step a code was taken for: each code works once. */
  lastStep: number | null;
}

export interface StaffSecretRepository {
  findAuthenticator(staffId: string): Promise<StaffAuthenticator | null>;
  saveAuthenticator(authenticator: StaffAuthenticator): Promise<void>;
  /** Replaces every backup code with these hashes. */
  replaceBackupCodes(
    staffId: string,
    hashes: readonly string[],
    at: string,
  ): Promise<void>;
  /** Marks one unused code used. False when there is none with this hash. */
  useBackupCode(staffId: string, hash: string, at: string): Promise<boolean>;
  backupCodesLeft(staffId: string): Promise<number>;
  /** Wrong passwords and wrong codes are counted apart. */
  attempts(staffId: string, kind: 'password' | 'code'): Promise<Attempts>;
  saveAttempts(
    staffId: string,
    kind: 'password' | 'code',
    attempts: Attempts,
  ): Promise<void>;
}

/** The step between the password and the authenticator code. */
export interface StaffPendingSignIn {
  id: string;
  staffId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
}

export const STAFF_SESSION_END_REASONS = [
  'signed_out',
  'suspended',
  'removed',
  'role_changed',
  'reuse_detected',
] as const;
export type StaffSessionEndReason = (typeof STAFF_SESSION_END_REASONS)[number];

/** A staff session and the token pair it holds now. */
export interface StaffSession {
  id: string;
  staffId: string;
  startedAt: string;
  /** Twelve hours after `startedAt`: nothing outlives it. */
  endsAt: string;
  secondStep: 'authenticator' | 'backup_code';
  accessHash: string;
  accessExpiresAt: string;
  refreshHash: string;
  /** The refresh token this pair replaced, answered again for a short while. */
  previousRefreshHash: string | null;
  rotatedAt: string | null;
  endedAt: string | null;
  endReason: StaffSessionEndReason | null;
}

export interface StaffSessionRepository {
  insertPendingSignIn(pending: StaffPendingSignIn): Promise<void>;
  findPendingSignIn(tokenHash: string): Promise<StaffPendingSignIn | null>;
  savePendingSignIn(pending: StaffPendingSignIn): Promise<void>;
  insert(session: StaffSession): Promise<void>;
  save(session: StaffSession): Promise<void>;
  findByAccessHash(hash: string): Promise<StaffSession | null>;
  /** The session whose current, or previous, refresh token this is. */
  findByRefreshHash(hash: string): Promise<StaffSession | null>;
  /** Ends every open session of a staff member. */
  endAll(
    staffId: string,
    reason: StaffSessionEndReason,
    at: string,
  ): Promise<void>;
}

/**
 * The platform trail (ADR 0120): what staff do, in a hash chain of its own.
 * Never a password, a code, a token or a secret in `details`.
 */
export interface PlatformTrailEvent {
  /** Null for the server itself: the first administrator's invitation. */
  actorStaffId: string | null;
  action: 'create' | 'update' | 'delete';
  entityType: string;
  entityId: string;
  details: Record<string, string | number | boolean | null>;
}

export interface PlatformTrail {
  record(event: PlatformTrailEvent): Promise<void>;
}
