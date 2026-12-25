import type { Messenger } from '@hk/core/comms/application';
import { retryAdviceOf } from '@hk/core/comms/domain';
import type {
  BackupCodeMaker,
  OtpCodec,
  PasswordHasher,
  SecretBox,
  TokenCodec,
  TotpEngine,
} from '@hk/core/identity/application';
import {
  BACKUP_CODE_RULES,
  checkPassword,
  formatBackupCode,
  isAuthenticatorCode,
  judgeAttempt,
  normalizeBackupCode,
  NO_PASSWORD_ATTEMPTS,
} from '@hk/core/identity/domain';
import {
  HK_ADMIN_ROLE_KEY,
  HK_ADMIN_ROLE_NAME,
  STAFF_ERRORS,
  STAFF_LOCKOUT_RULES,
  STAFF_RULES,
  STAFF_SESSION_RULES,
  inviteExpiry,
  isAdminRole,
  isInviteOpen,
  judgeStaffChange,
  parseStaffEmail,
  parseStaffName,
  parseStaffRoleName,
  parseStaffRolePermissions,
  permissionsBeyond,
  permissionsOfRole,
  staffFailure,
  staffTokenExpiries,
  type StaffChange,
  type StaffMember,
  type StaffRole,
} from '@hk/core/staff/domain';
import type { PlatformPermission } from '@hk/contracts/permissions';
import type {
  Clock,
  DomainError,
  Locale,
  Result,
} from '@hk/platform/universal';
import type {
  PlatformTrail,
  StaffActor,
  StaffInviteRepository,
  StaffRepository,
  StaffRoleRepository,
  StaffSecretRepository,
  StaffSession,
  StaffSessionEndReason,
  StaffSessionRepository,
  StaffUnitOfWork,
  StoredStaffInvite,
} from './ports';
import { staffInviteMessage } from './staff-invite-message';

/** The use cases of HK's staff accounts (ADR 0120). None runs offline. */
export const STAFF_USE_CASES = {
  startPlatform: { name: 'core.staff.start_platform', offline: false },
  invite: { name: 'core.staff.invite', offline: false },
  revokeInvite: { name: 'core.staff.revoke_invite', offline: false },
  listInvites: { name: 'core.staff.list_invites', offline: false },
  openInvite: { name: 'core.staff.open_invite', offline: false },
  acceptInvite: { name: 'core.staff.accept_invite', offline: false },
  signIn: { name: 'core.staff.sign_in', offline: false },
  completeSignIn: { name: 'core.staff.complete_sign_in', offline: false },
  refresh: { name: 'core.staff.refresh', offline: false },
  authenticate: { name: 'core.staff.authenticate', offline: false },
  signOut: { name: 'core.staff.sign_out', offline: false },
  listStaff: { name: 'core.staff.list_staff', offline: false },
  listRoles: { name: 'core.staff.list_roles', offline: false },
  createRole: { name: 'core.staff.create_role', offline: false },
  updateRole: { name: 'core.staff.update_role', offline: false },
  deleteRole: { name: 'core.staff.delete_role', offline: false },
  changeStaff: { name: 'core.staff.change_staff', offline: false },
} as const;

export const STAFF_PERMISSIONS = {
  view: 'platform:staff.view',
  manage: 'platform:staff.manage',
} as const satisfies Record<string, PlatformPermission>;

export interface StaffOptions {
  staff: StaffRepository;
  roles: StaffRoleRepository;
  invites: StaffInviteRepository;
  secrets: StaffSecretRepository;
  sessions: StaffSessionRepository;
  unitOfWork: StaffUnitOfWork;
  trail: PlatformTrail;
  /** Identity's, as they are. */
  passwordHasher: PasswordHasher;
  totp: TotpEngine;
  secretBox: SecretBox;
  tokens: TokenCodec;
  /** Keys backup codes, as identity's are. */
  otpCodec: OtpCodec;
  makeBackupCode: BackupCodeMaker;
  clock: Clock;
  newId: () => string;
  /** What the authenticator app shows above the code: "HK staff". */
  issuer: string;
  /** Sends the email that carries an invitation (ADR 0122). */
  messenger: Pick<Messenger, 'send'>;
  /** The link an invitation's email carries, with its token. */
  inviteLink: (token: string) => string;
  /** The platform's name, as staff know it: "HK". */
  appName: string;
}

/**
 * What became of an invitation's email: `sent`, a provider took it;
 * `unknown`, it timed out and may have gone out. Revoke the invitation and
 * invite again if it does not arrive.
 */
export type StaffInviteDelivery = 'sent' | 'unknown';

export interface StaffView {
  id: string;
  email: string;
  name: string;
  roleId: string;
  status: StaffMember['status'];
  createdAt: string;
}

export interface StaffInviteView {
  id: string;
  email: string;
  name: string;
  roleId: string;
  expiresAt: string;
  createdAt: string;
}

export interface StaffTokens {
  sessionId: string;
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  /** The session's end: no refresh goes past it. */
  refreshExpiresAt: string;
}

/** What the admin gateway passes on for a request: who, with what. */
export interface AuthenticatedStaff {
  staffId: string;
  sessionId: string;
  permissions: PlatformPermission[];
}

export interface StaffService {
  /**
   * The first administrator's invitation, made by a command on the server
   * while there is no staff member at all. Asked again before anyone took
   * it, the earlier link stops working and a new one is given.
   */
  startPlatform(input: { email: unknown; name: unknown }): Promise<{
    inviteId: string;
    token: string;
    expiresAt: string;
  }>;
  /**
   * Needs `platform:staff.manage`, and every permission of the role. The
   * link goes by email to the person invited, and only there: the answer
   * never holds it (ADR 0122). When the email certainly could not be sent,
   * the invitation is revoked and STAFF_INVITE_NOT_SENT refuses.
   */
  invite(input: {
    actor: StaffActor;
    email: unknown;
    name: unknown;
    roleId: string;
    /** The email's language. English when left out. */
    locale?: Locale;
  }): Promise<{
    inviteId: string;
    expiresAt: string;
    delivery: StaffInviteDelivery;
  }>;
  revokeInvite(input: { actor: StaffActor; inviteId: string }): Promise<void>;
  listInvites(input: { actor: StaffActor }): Promise<StaffInviteView[]>;
  /**
   * What the invitation is for, with a new authenticator secret to add in
   * the app. Opened again, the secret is replaced.
   */
  openInvite(input: { token: string }): Promise<{
    email: string;
    name: string;
    roleName: string;
    secret: string;
    uri: string;
    expiresAt: string;
  }>;
  /**
   * Makes the account: the password, and a code from the authenticator
   * set up in `openInvite`. The backup codes are shown once.
   */
  acceptInvite(input: {
    token: string;
    password: unknown;
    code: unknown;
  }): Promise<{ staffId: string; backupCodes: string[] }>;
  /** The first step: email and password. */
  signIn(input: { email: unknown; password: unknown }): Promise<{
    signInToken: string;
    expiresAt: string;
  }>;
  /** The second step: a code from the authenticator, or a backup code. */
  completeSignIn(input: {
    signInToken: string;
    code: unknown;
  }): Promise<StaffTokens>;
  refresh(input: { refreshToken: string }): Promise<StaffTokens>;
  /** For the admin gateway, on every request. */
  authenticate(input: { accessToken: string }): Promise<AuthenticatedStaff>;
  signOut(input: { accessToken: string }): Promise<void>;
  listStaff(input: { actor: StaffActor }): Promise<StaffView[]>;
  listRoles(input: { actor: StaffActor }): Promise<StaffRole[]>;
  createRole(input: {
    actor: StaffActor;
    name: unknown;
    permissions: unknown;
  }): Promise<StaffRole>;
  updateRole(input: {
    actor: StaffActor;
    roleId: string;
    name?: unknown;
    permissions?: unknown;
  }): Promise<StaffRole>;
  deleteRole(input: { actor: StaffActor; roleId: string }): Promise<void>;
  /**
   * Gives a staff member another role, suspends them, lets them in again,
   * or removes them for good. Every change but letting in ends their
   * sessions.
   */
  changeStaff(input: {
    actor: StaffActor;
    staffId: string;
    change: StaffChange;
    roleId?: string;
  }): Promise<StaffView>;
}

const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const plusSeconds = (now: Date, seconds: number): string =>
  new Date(now.getTime() + seconds * 1000).toISOString();

const viewOf = (member: StaffMember): StaffView => ({
  id: member.id,
  email: member.email,
  name: member.name,
  roleId: member.roleId,
  status: member.status,
  createdAt: member.createdAt,
});

const inviteViewOf = (invite: StoredStaffInvite): StaffInviteView => ({
  id: invite.id,
  email: invite.email,
  name: invite.name,
  roleId: invite.roleId,
  expiresAt: invite.expiresAt,
  createdAt: invite.createdAt,
});

const denied = (): DomainError =>
  staffFailure(STAFF_ERRORS.ACCESS_DENIED, 'You may not do this.', 'forbidden');

const tokenInvalid = (): DomainError =>
  staffFailure(
    STAFF_ERRORS.TOKEN_INVALID,
    'This link or session is not valid any more.',
    'validation',
  );

const credentialsInvalid = (): DomainError =>
  staffFailure(
    STAFF_ERRORS.CREDENTIALS_INVALID,
    'The email or password is wrong.',
    'validation',
  );

const locked = (retryAfterSeconds: number): DomainError =>
  staffFailure(
    STAFF_ERRORS.LOCKED,
    'Too many wrong attempts. Try again later.',
    'conflict',
    { retryAfterSeconds },
  );

/**
 * A hash to check a password against when there is no staff member, so a
 * wrong email takes as long as a wrong password (ADR 0016).
 */
const NO_ONE = 'no-one';

export const createStaff = (options: StaffOptions): StaffService => {
  const { staff, roles, invites, secrets, sessions, unitOfWork, trail } =
    options;
  const now = () => options.clock.now();
  let decoyHash: Promise<string> | null = null;
  const decoy = (): Promise<string> =>
    (decoyHash ??= options.passwordHasher.hash(`${NO_ONE}-Decoy-0`));

  const backupHash = (staffId: string, code: string): string =>
    options.otpCodec.hash(code, `staff-backup-code|${staffId}`);

  /** The actor as storage has them now: active, with their role's permissions. */
  const actorOf = async (
    actor: StaffActor,
  ): Promise<{ member: StaffMember; permissions: PlatformPermission[] }> => {
    const member = await staff.findById(actor.staffId);
    if (member?.status !== 'active') throw denied();
    const role = await roles.findById(member.roleId);
    if (!role) throw denied();
    return { member, permissions: permissionsOfRole(role) };
  };

  const allowed = async (actor: StaffActor, permission: PlatformPermission) => {
    // The token's permissions and storage's must both allow it.
    if (!actor.permissions.includes(permission)) throw denied();
    const found = await actorOf(actor);
    if (!found.permissions.includes(permission)) throw denied();
    return found;
  };

  const notBeyond = (held: readonly string[], wanted: readonly string[]) => {
    const beyond = permissionsBeyond(held, wanted);
    if (beyond.length > 0) {
      throw staffFailure(
        STAFF_ERRORS.BEYOND_OWN_ACCESS,
        'You cannot give a permission you do not hold.',
        'forbidden',
        { permissions: beyond.length },
      );
    }
  };

  const adminRole = async (at: string): Promise<StaffRole> => {
    const found = await roles.findByKey(HK_ADMIN_ROLE_KEY);
    if (found) return found;
    const role: StaffRole = {
      id: options.newId(),
      key: HK_ADMIN_ROLE_KEY,
      name: HK_ADMIN_ROLE_NAME,
      permissions: [],
      createdAt: at,
    };
    await roles.insert(role);
    return role;
  };

  const newInvite = async (input: {
    email: string;
    name: string;
    roleId: string;
    invitedBy: string | null;
    at: Date;
  }) => {
    const token = options.tokens.generate('invite');
    const invite: StoredStaffInvite = {
      id: options.newId(),
      email: input.email,
      name: input.name,
      roleId: input.roleId,
      tokenHash: options.tokens.hash(token),
      invitedBy: input.invitedBy,
      createdAt: input.at.toISOString(),
      expiresAt: inviteExpiry(input.at),
      acceptedAt: null,
      revokedAt: null,
      setupSecret: null,
    };
    await invites.insert(invite);
    return { invite, token };
  };

  const emailFree = async (email: string, at: Date) => {
    if (
      (await staff.findByEmail(email)) ||
      (await invites.findOpenByEmail(email, at.toISOString()))
    ) {
      throw staffFailure(
        STAFF_ERRORS.EMAIL_TAKEN,
        'This email is staff already, or has an open invitation.',
        'conflict',
      );
    }
  };

  const startPlatform: StaffService['startPlatform'] = async (input) => {
    const email = unwrap(parseStaffEmail(input.email));
    const name = unwrap(parseStaffName(input.name));
    const at = now();
    return unitOfWork.run(async () => {
      await staff.lockDirectory();
      if ((await staff.countAll()) > 0) {
        throw staffFailure(
          STAFF_ERRORS.ALREADY_STARTED,
          'There is staff already: invite from the admin website.',
          'conflict',
        );
      }
      const role = await adminRole(at.toISOString());
      // A lost link: the earlier one stops working.
      for (const open of await invites.listOpen(at.toISOString())) {
        await invites.save({ ...open, revokedAt: at.toISOString() });
      }
      const { invite, token } = await newInvite({
        email,
        name,
        roleId: role.id,
        invitedBy: null,
        at,
      });
      await trail.record({
        actorStaffId: null,
        action: 'create',
        entityType: 'platform.staff_invite',
        entityId: invite.id,
        details: { roleId: role.id, first: true },
      });
      return { inviteId: invite.id, token, expiresAt: invite.expiresAt };
    });
  };

  const invite: StaffService['invite'] = async (input) => {
    const email = unwrap(parseStaffEmail(input.email));
    const name = unwrap(parseStaffName(input.name));
    const at = now();
    const made = await unitOfWork.run(async () => {
      const { permissions } = await allowed(
        input.actor,
        STAFF_PERMISSIONS.manage,
      );
      const role = await roles.findById(input.roleId);
      if (!role) {
        throw staffFailure(
          STAFF_ERRORS.ROLE_NOT_FOUND,
          'There is no such role.',
          'not-found',
        );
      }
      notBeyond(permissions, permissionsOfRole(role));
      await emailFree(email, at);
      const made = await newInvite({
        email,
        name,
        roleId: role.id,
        invitedBy: input.actor.staffId,
        at,
      });
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: 'create',
        entityType: 'platform.staff_invite',
        entityId: made.invite.id,
        details: { roleId: role.id },
      });
      return made;
    });
    // After the invitation is stored, never inside its transaction: a slow
    // provider holds no lock, and an email never goes out for an
    // invitation that was not kept.
    const delivery = await sendInvite(made.invite, made.token, input.locale);
    if (delivery === 'not_sent') {
      await unitOfWork.run(async () => {
        const current = await invites.findById(made.invite.id);
        if (
          current &&
          current.revokedAt === null &&
          current.acceptedAt === null
        ) {
          await invites.save({ ...current, revokedAt: now().toISOString() });
        }
        await trail.record({
          actorStaffId: input.actor.staffId,
          action: 'update',
          entityType: 'platform.staff_invite',
          entityId: made.invite.id,
          details: { revoked: 'not_sent' },
        });
      });
      throw staffFailure(
        STAFF_ERRORS.INVITE_NOT_SENT,
        'The invitation email could not be sent, so the invitation was withdrawn. Try again later.',
        'invariant',
      );
    }
    return {
      inviteId: made.invite.id,
      expiresAt: made.invite.expiresAt,
      delivery,
    };
  };

  /** Sends an invitation's link to its email. Never throws. */
  const sendInvite = async (
    stored: StoredStaffInvite,
    token: string,
    locale: Locale | undefined,
  ): Promise<StaffInviteDelivery | 'not_sent'> => {
    try {
      await options.messenger.send(
        staffInviteMessage({
          to: stored.email,
          link: options.inviteLink(token),
          locale: locale ?? 'en',
          appName: options.appName,
          hours: STAFF_RULES.inviteTtlHours,
        }),
      );
      return 'sent';
    } catch (error) {
      return retryAdviceOf(error) === 'unknown' ? 'unknown' : 'not_sent';
    }
  };

  const revokeInvite: StaffService['revokeInvite'] = (input) =>
    unitOfWork.run(async () => {
      await allowed(input.actor, STAFF_PERMISSIONS.manage);
      const at = now();
      const found = await invites.findById(input.inviteId);
      if (!found || !isInviteOpen(found, at)) {
        throw staffFailure(
          STAFF_ERRORS.INVITE_NOT_FOUND,
          'There is no such open invitation.',
          'not-found',
        );
      }
      await invites.save({ ...found, revokedAt: at.toISOString() });
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: 'delete',
        entityType: 'platform.staff_invite',
        entityId: found.id,
        details: {},
      });
    });

  const listInvites: StaffService['listInvites'] = (input) =>
    unitOfWork.run(async () => {
      await allowed(input.actor, STAFF_PERMISSIONS.view);
      return (await invites.listOpen(now().toISOString())).map(inviteViewOf);
    });

  const openOf = async (token: string, at: Date) => {
    if (typeof token !== 'string' || token === '') throw tokenInvalid();
    const found = await invites.findByTokenHash(options.tokens.hash(token));
    if (!found || !isInviteOpen(found, at)) throw tokenInvalid();
    return found;
  };

  const openInvite: StaffService['openInvite'] = (input) =>
    unitOfWork.run(async () => {
      const at = now();
      const found = await openOf(input.token, at);
      const role = await roles.findById(found.roleId);
      if (!role) throw tokenInvalid();
      const secret = options.totp.newSecret();
      await invites.save({
        ...found,
        setupSecret: options.secretBox.seal(secret),
      });
      return {
        email: found.email,
        name: found.name,
        roleName: role.name,
        secret,
        // The app shows "HK staff: <name>", never the email.
        uri: options.totp.uri({
          secret,
          issuer: options.issuer,
          label: found.name,
        }),
        expiresAt: found.expiresAt,
      };
    });

  const acceptInvite: StaffService['acceptInvite'] = async (input) => {
    const at = now();
    const ready = await unitOfWork.run(async () => {
      const found = await openOf(input.token, at);
      if (!found.setupSecret) throw tokenInvalid();
      return found;
    });
    unwrap(
      mapWeak(
        checkPassword(input.password, {
          identity: [ready.name, ready.email, ready.email.split('@')[0]],
        }),
      ),
    );
    const passwordHash = await options.passwordHasher.hash(
      input.password as string,
    );
    return unitOfWork.run(async () => {
      await staff.lockDirectory();
      // Read again under the lock: taken, revoked or opened again meanwhile.
      const found = await openOf(input.token, at);
      if (
        !found.setupSecret ||
        found.setupSecret.ciphertext !== ready.setupSecret?.ciphertext
      ) {
        throw tokenInvalid();
      }
      const secret = options.secretBox.open(found.setupSecret);
      const step =
        isAuthenticatorCode(input.code) &&
        options.totp.matchStep({ secret, code: input.code, at });
      if (typeof step !== 'number') {
        throw staffFailure(
          STAFF_ERRORS.CODE_INVALID,
          'The code is wrong. Check the time on the phone and try again.',
        );
      }
      if (await staff.findByEmail(found.email)) {
        throw staffFailure(
          STAFF_ERRORS.EMAIL_TAKEN,
          'This email is staff already.',
          'conflict',
        );
      }
      const role = await roles.findById(found.roleId);
      if (!role) throw tokenInvalid();
      const member: StaffMember = {
        id: options.newId(),
        email: found.email,
        name: found.name,
        roleId: role.id,
        status: 'active',
        passwordHash,
        createdAt: at.toISOString(),
        invitedBy: found.invitedBy,
      };
      await staff.insert(member);
      await secrets.saveAuthenticator({
        staffId: member.id,
        secret: found.setupSecret,
        lastStep: step,
      });
      const codes = new Set<string>();
      while (codes.size < BACKUP_CODE_RULES.count) {
        codes.add(options.makeBackupCode());
      }
      await secrets.replaceBackupCodes(
        member.id,
        [...codes].map((code) => backupHash(member.id, code)),
        at.toISOString(),
      );
      await invites.save({
        ...found,
        acceptedAt: at.toISOString(),
        setupSecret: null,
      });
      await trail.record({
        actorStaffId: member.id,
        action: 'create',
        entityType: 'platform.staff',
        entityId: member.id,
        details: { inviteId: found.id, roleId: role.id },
      });
      return {
        staffId: member.id,
        backupCodes: [...codes].map(formatBackupCode),
      };
    });
  };

  /** Counts an attempt before the secret is checked; refuses when locked. */
  const countAttempt = async (staffId: string, kind: 'password' | 'code') => {
    const verdict = judgeAttempt(
      await secrets.attempts(staffId, kind),
      now(),
      STAFF_LOCKOUT_RULES,
    );
    if (!verdict.allowed) throw locked(verdict.retryAfterSeconds);
    await secrets.saveAttempts(staffId, kind, verdict.next);
  };

  const signIn: StaffService['signIn'] = async (input) => {
    const email = parseStaffEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';
    const member = email.ok
      ? await unitOfWork.run(() => staff.findByEmail(email.value))
      : null;
    if (member?.status !== 'active') {
      await options.passwordHasher.verify(password, await decoy());
      throw credentialsInvalid();
    }
    // The attempt is counted, and committed, before the password is checked.
    await unitOfWork.run(() => countAttempt(member.id, 'password'));
    const right = await options.passwordHasher.verify(
      password,
      member.passwordHash,
    );
    if (!right) throw credentialsInvalid();
    const token = options.tokens.generate('sign_in');
    const at = now();
    await unitOfWork.run(async () => {
      await secrets.saveAttempts(member.id, 'password', NO_PASSWORD_ATTEMPTS);
      await sessions.insertPendingSignIn({
        id: options.newId(),
        staffId: member.id,
        tokenHash: options.tokens.hash(token),
        expiresAt: plusSeconds(at, STAFF_RULES.pendingSignInTtlSeconds),
        usedAt: null,
      });
    });
    return {
      signInToken: token,
      expiresAt: plusSeconds(at, STAFF_RULES.pendingSignInTtlSeconds),
    };
  };

  const issue = (
    startedAt: string,
    at: Date,
  ): {
    tokens: Omit<StaffTokens, 'sessionId'>;
    accessHash: string;
    refreshHash: string;
  } => {
    const accessToken = options.tokens.generate('access');
    const refreshToken = options.tokens.generate('refresh');
    const expiries = staffTokenExpiries(at, startedAt);
    return {
      tokens: {
        accessToken,
        accessExpiresAt: expiries.accessExpiresAt,
        refreshToken,
        refreshExpiresAt: expiries.refreshExpiresAt,
      },
      accessHash: options.tokens.hash(accessToken),
      refreshHash: options.tokens.hash(refreshToken),
    };
  };

  const completeSignIn: StaffService['completeSignIn'] = async (input) => {
    const at = now();
    const pending = await unitOfWork.run(async () => {
      if (typeof input.signInToken !== 'string') throw tokenInvalid();
      const found = await sessions.findPendingSignIn(
        options.tokens.hash(input.signInToken),
      );
      if (
        !found ||
        found.usedAt !== null ||
        found.expiresAt <= at.toISOString()
      ) {
        throw tokenInvalid();
      }
      await countAttempt(found.staffId, 'code');
      return found;
    });
    return unitOfWork.run(async () => {
      // Read again: two requests with one sign-in token, each with a
      // different good code, start one session, not two.
      const current = await sessions.findPendingSignIn(pending.tokenHash);
      if (
        !current ||
        current.usedAt !== null ||
        current.expiresAt <= at.toISOString()
      ) {
        throw tokenInvalid();
      }
      const member = await staff.findById(pending.staffId);
      const authenticator = await secrets.findAuthenticator(pending.staffId);
      if (member?.status !== 'active' || !authenticator) throw tokenInvalid();
      let secondStep: StaffSession['secondStep'] | null = null;
      if (isAuthenticatorCode(input.code)) {
        const step = options.totp.matchStep({
          secret: options.secretBox.open(authenticator.secret),
          code: input.code,
          at,
        });
        // Each code works once.
        if (
          step !== null &&
          (authenticator.lastStep === null || step > authenticator.lastStep)
        ) {
          await secrets.saveAuthenticator({ ...authenticator, lastStep: step });
          secondStep = 'authenticator';
        }
      } else {
        const backup = normalizeBackupCode(input.code);
        if (
          backup !== null &&
          (await secrets.useBackupCode(
            member.id,
            backupHash(member.id, backup),
            at.toISOString(),
          ))
        ) {
          secondStep = 'backup_code';
        }
      }
      if (secondStep === null) {
        throw staffFailure(STAFF_ERRORS.CODE_INVALID, 'The code is wrong.');
      }
      await secrets.saveAttempts(member.id, 'code', NO_PASSWORD_ATTEMPTS);
      await sessions.savePendingSignIn({
        ...pending,
        usedAt: at.toISOString(),
      });
      const startedAt = at.toISOString();
      const pair = issue(startedAt, at);
      const session: StaffSession = {
        id: options.newId(),
        staffId: member.id,
        startedAt,
        endsAt: pair.tokens.refreshExpiresAt,
        secondStep,
        accessHash: pair.accessHash,
        accessExpiresAt: pair.tokens.accessExpiresAt,
        refreshHash: pair.refreshHash,
        previousRefreshHash: null,
        rotatedAt: null,
        endedAt: null,
        endReason: null,
      };
      await sessions.insert(session);
      await trail.record({
        actorStaffId: member.id,
        action: 'create',
        entityType: 'platform.staff_session',
        entityId: session.id,
        details: {
          secondStep,
          ...(secondStep === 'backup_code'
            ? { backupCodesLeft: await secrets.backupCodesLeft(member.id) }
            : {}),
        },
      });
      return { sessionId: session.id, ...pair.tokens };
    });
  };

  const endSession = async (
    session: StaffSession,
    reason: StaffSessionEndReason,
    at: Date,
  ) => {
    await sessions.save({
      ...session,
      endedAt: at.toISOString(),
      endReason: reason,
    });
  };

  const refresh: StaffService['refresh'] = (input) =>
    unitOfWork.run(async () => {
      const at = now();
      if (typeof input.refreshToken !== 'string') throw tokenInvalid();
      const hash = options.tokens.hash(input.refreshToken);
      const found = await sessions.findByRefreshHash(hash);
      if (
        !found ||
        found.endedAt !== null ||
        found.endsAt <= at.toISOString()
      ) {
        throw tokenInvalid();
      }
      if (found.refreshHash !== hash) {
        // An old refresh token: a lost reply, sent again at once, is
        // answered again; any later use may be a stolen copy.
        const retry =
          found.previousRefreshHash === hash &&
          found.rotatedAt !== null &&
          at.getTime() - Date.parse(found.rotatedAt) <=
            STAFF_SESSION_RULES.retryGraceSeconds * 1000;
        if (!retry) {
          await endSession(found, 'reuse_detected', at);
          await trail.record({
            actorStaffId: found.staffId,
            action: 'update',
            entityType: 'platform.staff_session',
            entityId: found.id,
            details: { ended: 'reuse_detected' },
          });
          throw tokenInvalid();
        }
      }
      const member = await staff.findById(found.staffId);
      if (member?.status !== 'active') throw tokenInvalid();
      const pair = issue(found.startedAt, at);
      await sessions.save({
        ...found,
        accessHash: pair.accessHash,
        accessExpiresAt: pair.tokens.accessExpiresAt,
        refreshHash: pair.refreshHash,
        previousRefreshHash:
          found.refreshHash === hash ? hash : found.previousRefreshHash,
        rotatedAt:
          found.refreshHash === hash ? at.toISOString() : found.rotatedAt,
      });
      return { sessionId: found.id, ...pair.tokens };
    });

  const liveSession = async (accessToken: string, at: Date) => {
    if (typeof accessToken !== 'string' || accessToken === '') {
      throw tokenInvalid();
    }
    const found = await sessions.findByAccessHash(
      options.tokens.hash(accessToken),
    );
    if (
      !found ||
      found.endedAt !== null ||
      found.accessExpiresAt <= at.toISOString() ||
      found.endsAt <= at.toISOString()
    ) {
      throw tokenInvalid();
    }
    return found;
  };

  const authenticate: StaffService['authenticate'] = (input) =>
    unitOfWork.run(async () => {
      const found = await liveSession(input.accessToken, now());
      const member = await staff.findById(found.staffId);
      const role = member ? await roles.findById(member.roleId) : null;
      if (member?.status !== 'active' || !role) throw tokenInvalid();
      return {
        staffId: member.id,
        sessionId: found.id,
        permissions: permissionsOfRole(role),
      };
    });

  const signOut: StaffService['signOut'] = (input) =>
    unitOfWork.run(async () => {
      const at = now();
      const found = await liveSession(input.accessToken, at);
      await endSession(found, 'signed_out', at);
      await trail.record({
        actorStaffId: found.staffId,
        action: 'update',
        entityType: 'platform.staff_session',
        entityId: found.id,
        details: { ended: 'signed_out' },
      });
    });

  const listStaff: StaffService['listStaff'] = (input) =>
    unitOfWork.run(async () => {
      await allowed(input.actor, STAFF_PERMISSIONS.view);
      return (await staff.list()).map(viewOf);
    });

  const listRoles: StaffService['listRoles'] = (input) =>
    unitOfWork.run(async () => {
      await allowed(input.actor, STAFF_PERMISSIONS.view);
      return roles.list();
    });

  const nameFree = async (name: string, except: string | null) => {
    const found = await roles.findByName(name);
    if (found && found.id !== except) {
      throw staffFailure(
        STAFF_ERRORS.ROLE_NAME_TAKEN,
        'Another role has this name.',
        'conflict',
      );
    }
  };

  const createRole: StaffService['createRole'] = async (input) => {
    const name = unwrap(parseStaffRoleName(input.name));
    const permissions = unwrap(parseStaffRolePermissions(input.permissions));
    return unitOfWork.run(async () => {
      await staff.lockDirectory();
      const actor = await allowed(input.actor, STAFF_PERMISSIONS.manage);
      notBeyond(actor.permissions, permissions);
      await nameFree(name, null);
      const role: StaffRole = {
        id: options.newId(),
        key: null,
        name,
        permissions,
        createdAt: now().toISOString(),
      };
      await roles.insert(role);
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: 'create',
        entityType: 'platform.staff_role',
        entityId: role.id,
        details: { name, permissions: permissions.join(',') },
      });
      return role;
    });
  };

  const roleToChange = async (roleId: string) => {
    const role = await roles.findById(roleId);
    if (!role) {
      throw staffFailure(
        STAFF_ERRORS.ROLE_NOT_FOUND,
        'There is no such role.',
        'not-found',
      );
    }
    if (isAdminRole(role)) {
      throw staffFailure(
        STAFF_ERRORS.ROLE_LOCKED,
        'The administrator’s role is never changed.',
        'conflict',
      );
    }
    return role;
  };

  const updateRole: StaffService['updateRole'] = async (input) => {
    const name =
      input.name === undefined ? null : unwrap(parseStaffRoleName(input.name));
    const permissions =
      input.permissions === undefined
        ? null
        : unwrap(parseStaffRolePermissions(input.permissions));
    return unitOfWork.run(async () => {
      await staff.lockDirectory();
      const actor = await allowed(input.actor, STAFF_PERMISSIONS.manage);
      const role = await roleToChange(input.roleId);
      // Both what it gives now and what it would: nobody edits a role
      // that reaches further than they do.
      notBeyond(actor.permissions, role.permissions);
      if (permissions) notBeyond(actor.permissions, permissions);
      if (name !== null) await nameFree(name, role.id);
      const changed: StaffRole = {
        ...role,
        name: name ?? role.name,
        permissions: permissions ?? role.permissions,
      };
      await roles.save(changed);
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: 'update',
        entityType: 'platform.staff_role',
        entityId: role.id,
        details: {
          name: changed.name,
          permissions: changed.permissions.join(','),
        },
      });
      return changed;
    });
  };

  const deleteRole: StaffService['deleteRole'] = (input) =>
    unitOfWork.run(async () => {
      await staff.lockDirectory();
      const actor = await allowed(input.actor, STAFF_PERMISSIONS.manage);
      const role = await roleToChange(input.roleId);
      notBeyond(actor.permissions, role.permissions);
      if ((await roles.countUses(role.id, now().toISOString())) > 0) {
        throw staffFailure(
          STAFF_ERRORS.ROLE_IN_USE,
          'Someone holds this role, or held it, or is invited with it.',
          'conflict',
        );
      }
      await roles.delete(role.id);
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: 'delete',
        entityType: 'platform.staff_role',
        entityId: role.id,
        details: { name: role.name },
      });
    });

  const END_REASON: Record<
    Exclude<StaffChange, 'reinstate'>,
    StaffSessionEndReason
  > = {
    role: 'role_changed',
    suspend: 'suspended',
    remove: 'removed',
  };

  const changeStaff: StaffService['changeStaff'] = (input) =>
    unitOfWork.run(async () => {
      await staff.lockDirectory();
      const actor = await allowed(input.actor, STAFF_PERMISSIONS.manage);
      const target = await staff.findById(input.staffId);
      if (!target) {
        throw staffFailure(
          STAFF_ERRORS.STAFF_NOT_FOUND,
          'There is no such staff member.',
          'not-found',
        );
      }
      const current = await roles.findById(target.roleId);
      if (!current) throw denied();
      const next =
        input.change === 'role'
          ? await roles.findById(input.roleId ?? '')
          : null;
      if (input.change === 'role' && !next) {
        throw staffFailure(
          STAFF_ERRORS.ROLE_NOT_FOUND,
          'There is no such role.',
          'not-found',
        );
      }
      const verdict = judgeStaffChange({
        actorId: input.actor.staffId,
        target,
        targetIsAdmin: isAdminRole(current),
        newRoleIsAdmin: next ? isAdminRole(next) : undefined,
        activeAdmins: await staff.countActiveWithRole(current.id),
        change: input.change,
      });
      if (!verdict.allowed || (next && next.id === current.id)) {
        throw staffFailure(
          STAFF_ERRORS.CHANGE_REFUSED,
          'This change cannot be made.',
          'conflict',
          { reason: verdict.allowed ? 'no_change' : verdict.reason },
        );
      }
      // Nobody acts on someone who reaches further than they do, nor gives
      // a role that does.
      notBeyond(actor.permissions, permissionsOfRole(current));
      if (next) notBeyond(actor.permissions, permissionsOfRole(next));
      const at = now();
      const changed: StaffMember = {
        ...target,
        roleId: next ? next.id : target.roleId,
        status:
          input.change === 'suspend'
            ? 'suspended'
            : input.change === 'remove'
              ? 'removed'
              : input.change === 'reinstate'
                ? 'active'
                : target.status,
      };
      await staff.save(changed);
      if (input.change !== 'reinstate') {
        await sessions.endAll(
          target.id,
          END_REASON[input.change],
          at.toISOString(),
        );
      }
      await trail.record({
        actorStaffId: input.actor.staffId,
        action: input.change === 'remove' ? 'delete' : 'update',
        entityType: 'platform.staff',
        entityId: target.id,
        details: {
          change: input.change,
          ...(next ? { roleId: next.id } : {}),
        },
      });
      return viewOf(changed);
    });

  return {
    startPlatform,
    invite,
    revokeInvite,
    listInvites,
    openInvite,
    acceptInvite,
    signIn,
    completeSignIn,
    refresh,
    authenticate,
    signOut,
    listStaff,
    listRoles,
    createRole,
    updateRole,
    deleteRole,
    changeStaff,
  };
};

/** Identity's weak-password refusal, under staff's own code. */
const mapWeak = (result: Result<string>): Result<string> =>
  result.ok
    ? result
    : {
        ok: false,
        error: staffFailure(
          STAFF_ERRORS.PASSWORD_WEAK,
          'The password does not meet the rules.',
          'validation',
          { problems: String(result.error.details?.['problems'] ?? '') },
        ),
      };
