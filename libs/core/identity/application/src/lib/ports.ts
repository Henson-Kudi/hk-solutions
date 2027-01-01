import type { SystemRoleKey } from '@hk/contracts/permissions';
import type { ProductKey } from '@hk/contracts/product-manifest';
import type {
  Attempts,
  Authenticator,
  Identifier,
  IdentifierChange,
  IdentifierKind,
  Invite,
  MemberPin,
  Membership,
  OtpChallenge,
  OtpPurpose,
  Passkey,
  PasskeyChallenge,
  PasswordAttempts,
  PendingSignIn,
  RecoveryCanceller,
  RecoveryRequest,
  RecoveryStatus,
  Role,
  SealedSecret,
  Session,
  SessionRevokeReason,
  SessionTokenPair,
  StepUpStart,
  StepUpSubject,
  User,
} from '@hk/core/identity/domain';
import type { Locale } from '@hk/platform/universal';

/**
 * Where users are kept. Every implementation passes
 * userRepositoryConformance. Calls run inside IdentityUnitOfWork.run.
 *
 * A password hash never leaves through a User: it has its own two methods,
 * so code that only needs to know who someone is cannot leak it.
 */
export interface UserRepository {
  /**
   * Adds a user in status "pending", with every identifier unverified.
   * Rejects with IDENTITY_IDENTIFIER_TAKEN when an identifier is already
   * held by any user.
   */
  create(user: NewUser): Promise<User>;
  findById(id: string): Promise<User | null>;
  /** The user holding the identifier, verified or not. */
  findByIdentifier(identifier: Identifier): Promise<User | null>;
  /**
   * Marks the identifier verified at `at`, and makes a pending user active.
   * Rejects with IDENTITY_USER_NOT_FOUND when the user does not hold it.
   */
  markIdentifierVerified(
    userId: string,
    identifier: Identifier,
    at: string,
  ): Promise<User>;
  /**
   * Takes an UNVERIFIED identifier away from a user. Does nothing when the
   * user does not hold it or it is verified.
   */
  releaseUnverifiedIdentifier(
    userId: string,
    identifier: Identifier,
  ): Promise<void>;
  /** Removes a user that is still pending, with its identifiers. Does nothing otherwise. */
  discardPending(userId: string): Promise<void>;
  /**
   * Gives the user this phone number or email, verified at `at`, in place of
   * whichever of its kind they held (ADR 0092). Rejects with
   * IDENTITY_IDENTIFIER_TAKEN when another user holds it, and with
   * IDENTITY_USER_NOT_FOUND when the user is unknown.
   */
  putIdentifier(
    userId: string,
    identifier: Identifier,
    at: string,
  ): Promise<void>;
  /** Takes away the user's phone number or email of this kind, if any. */
  removeIdentifier(userId: string, kind: IdentifierKind): Promise<void>;
  /** The stored password hash, or null when none is set or the user is unknown. */
  passwordHashOf(userId: string): Promise<string | null>;
  setPasswordHash(userId: string, hash: string, at: string): Promise<void>;
}

export interface NewUser {
  id: string;
  name: string;
  locale: Locale;
  /** One or two: at most one phone and one email. */
  identifiers: readonly Identifier[];
  passwordHash: string | null;
  createdAt: string;
}

/**
 * Where one-time codes are kept. Every implementation passes
 * otpRepositoryConformance. Calls run inside IdentityUnitOfWork.run.
 */
export interface OtpRepository {
  create(challenge: OtpChallenge): Promise<void>;
  /**
   * The newest code for the identifier and purpose that has not been used or
   * killed, or null. It may be expired. On PostgreSQL the row is locked
   * until the unit of work ends, so two attempts cannot be judged at once.
   */
  findLive(
    identifier: Identifier,
    purpose: OtpPurpose,
  ): Promise<OtpChallenge | null>;
  /** When each code for the identifier and purpose was sent, since `since`. */
  sentTimes(
    identifier: Identifier,
    purpose: OtpPurpose,
    since: string,
  ): Promise<string[]>;
  /** Adds one to the wrong-attempt count. */
  recordAttempt(id: string): Promise<void>;
  /** Marks one code used or killed. */
  consume(id: string, at: string): Promise<void>;
  /**
   * Removes a code that was never delivered, as if it had not been made. It
   * then counts neither as sent nor towards the resend limits.
   */
  discard(id: string): Promise<void>;
  /** Kills every live code for the identifier and purpose. */
  consumeAll(
    identifier: Identifier,
    purpose: OtpPurpose,
    at: string,
  ): Promise<void>;
}

/**
 * Runs repository calls as one unit: a database transaction on the server.
 * Identity tables belong to no business, so there is no tenant here.
 *
 * Nothing slow or remote happens inside one: hashing a password and sending
 * a message are done outside.
 */
export interface IdentityUnitOfWork {
  run<T>(action: () => Promise<T>): Promise<T>;
}

/**
 * Hashes passwords with an algorithm made to be slow: Argon2id on the
 * server. The result carries its own parameters and salt.
 */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** False for a wrong password and for a hash it cannot read. Never throws for either. */
  verify(password: string, hash: string): Promise<boolean>;
  /**
   * True when a stored hash was made with weaker settings than today's, or
   * cannot be read. The password is then hashed again at the next sign-in,
   * the only moment the server holds it.
   */
  needsRehash(hash: string): boolean;
}

/** Makes one-time codes and their stored form. */
export interface OtpCodec {
  /** A new six-digit code from a secure random source. */
  generate(): string;
  /**
   * The stored form of a code: a keyed hash, in hex. `binding` ties it to
   * one user, identifier and purpose, so a code cannot be replayed for
   * another. The key is a server secret, so a copy of the table does not
   * reveal the codes.
   */
  hash(code: string, binding: string): string;
}

/** A session and one of its token pairs, found by a token. */
export interface FoundSession {
  session: Session;
  pair: SessionTokenPair;
}

/**
 * Where sessions and their token pairs are kept. Every implementation
 * passes sessionRepositoryConformance. Calls run inside
 * IdentityUnitOfWork.run.
 *
 * Only hashes of tokens are stored and looked up.
 */
export interface SessionRepository {
  /** Stores a new session with its first token pair. */
  create(session: Session, pair: SessionTokenPair): Promise<void>;
  findById(sessionId: string): Promise<Session | null>;
  /**
   * The pair with this refresh token hash, and its session, or null. On
   * PostgreSQL both rows are locked until the unit of work ends, so two
   * uses of one refresh token are judged one after the other.
   */
  findByRefreshHash(refreshHash: string): Promise<FoundSession | null>;
  /** The pair with this access token hash, and its session, or null. Takes no lock. */
  findByAccessHash(accessHash: string): Promise<FoundSession | null>;
  /** The newest pair that replaced the given one, or null. */
  findSuccessor(pairId: string): Promise<SessionTokenPair | null>;
  /** Adds the next pair of a session. */
  addPair(pair: SessionTokenPair): Promise<void>;
  /** Marks a pair used or killed at `at`. Keeps the first time if it already was. */
  retirePair(pairId: string, at: string): Promise<void>;
  /** Records that the session was used at `at`. */
  touch(sessionId: string, at: string): Promise<void>;
  /**
   * Ends a session. True when it was live; false when it is unknown or was
   * already ended, in which case nothing changes.
   */
  revoke(
    sessionId: string,
    at: string,
    reason: SessionRevokeReason,
  ): Promise<boolean>;
  /**
   * Ends every live session of a user, except `exceptSessionId` when given.
   * Returns how many were ended.
   */
  revokeAllForUser(
    userId: string,
    at: string,
    reason: SessionRevokeReason,
    exceptSessionId?: string | null,
  ): Promise<number>;
  /**
   * The user's sessions that can still be used at `now`: not ended, and
   * holding a current pair whose refresh token has not expired. Most
   * recently used first.
   */
  listLiveForUser(userId: string, now: string): Promise<Session[]>;
}

/**
 * Where the count of password attempts is kept, per user. Every
 * implementation passes passwordAttemptsConformance.
 */
export interface PasswordAttemptsRepository {
  /**
   * The count for a user, or NO_PASSWORD_ATTEMPTS when there is none. On
   * PostgreSQL the user's count is locked until the unit of work ends, so
   * attempts arriving together are counted one after the other.
   */
  read(userId: string): Promise<PasswordAttempts>;
  save(userId: string, attempts: PasswordAttempts): Promise<void>;
  /** Forgets the count: after a right password or a password reset. */
  clear(userId: string): Promise<void>;
}

export type TokenKind =
  | 'access'
  | 'refresh'
  | 'invite'
  | 'sign_in'
  /** The token in a recovery notice's cancel link (ADR 0090). */
  | 'recovery_cancel'
  /** The token in the cancel link of a phone number or email change (ADR 0092). */
  | 'identifier_change_cancel';

/** Makes session and invite tokens and their stored form. */
export interface TokenCodec {
  /** A new token: at least 256 bits from a secure random source. */
  generate(kind: TokenKind): string;
  /**
   * The stored form of a token, in hex. A plain SHA-256 is enough here,
   * unlike for a six-digit code: a token is too long to guess.
   */
  hash(token: string): string;
}

/**
 * Where passkeys are kept. Every implementation passes
 * passkeyRepositoryConformance. Calls run inside IdentityUnitOfWork.run.
 */
export interface PasskeyRepository {
  /**
   * Stores a passkey. Rejects with IDENTITY_PASSKEY_ALREADY_REGISTERED when
   * its credential id is already stored, for any user.
   */
  create(passkey: Passkey): Promise<void>;
  /**
   * The passkey with this credential id, or null. On PostgreSQL the row is
   * locked until the unit of work ends, so two uses of one passkey are
   * judged one after the other.
   */
  findByCredentialId(credentialId: string): Promise<Passkey | null>;
  /** The user's passkeys, oldest first. */
  listForUser(userId: string): Promise<Passkey[]>;
  /** Records a successful sign-in: the count the device reported, and when. */
  recordUse(
    passkeyId: string,
    use: { signCount: number; backedUp: boolean; at: string },
  ): Promise<void>;
  /** Renames one of the user's passkeys. False when the user has no such passkey. */
  rename(userId: string, passkeyId: string, name: string): Promise<boolean>;
  /** Removes one of the user's passkeys. False when the user has no such passkey. */
  remove(userId: string, passkeyId: string): Promise<boolean>;
}

/**
 * Where passkey challenges wait for their answer. Every implementation
 * passes passkeyChallengeConformance.
 */
export interface PasskeyChallengeRepository {
  create(challenge: PasskeyChallenge): Promise<void>;
  /**
   * Removes a challenge and returns it, or null when there is none. A
   * challenge can be taken once: of two takes at the same moment, one gets
   * it and the other gets null.
   */
  take(challengeId: string): Promise<PasskeyChallenge | null>;
}

/** What the server sends a device to start a passkey ceremony. */
export interface PasskeyOptions {
  /** The random value the device must sign, in URL-safe base64. */
  challenge: string;
  /**
   * The options object for the browser or the app, ready to be sent as
   * JSON: what navigator.credentials.create() or .get() is given.
   */
  options: Readonly<Record<string, unknown>>;
}

/** A credential a device has just made, checked and ready to store. */
export interface RegisteredCredential {
  credentialId: string;
  publicKey: string;
  signCount: number;
  transports: string[];
  multiDevice: boolean;
  backedUp: boolean;
}

/** What a checked sign-in response says. */
export interface VerifiedAssertion {
  /** The use count the device reported. */
  signCount: number;
  backedUp: boolean;
  /** The user id the device says the passkey is for, or null when it gave none. */
  userId: string | null;
}

/**
 * The WebAuthn part of passkeys: making the options a device needs and
 * checking what it sends back. On the server this wraps a WebAuthn library
 * and is configured with the site's name and the origins it is served
 * from.
 *
 * A response comes from outside and is `unknown` here. The verify methods
 * answer null for anything that does not check out, whatever the reason,
 * and do not throw for it.
 */
export interface PasskeyVerifier {
  registrationOptions(input: {
    userId: string;
    /** Shown by the device next to the passkey: the phone number or email. */
    userName: string;
    displayName: string;
    /** Passkeys the person already has, so a device does not register twice. */
    exclude: readonly Pick<Passkey, 'credentialId' | 'transports'>[];
  }): Promise<PasskeyOptions>;
  /**
   * Checks a registration response: it answers this challenge, was made on
   * one of our origins for our site, and the device verified the person.
   */
  verifyRegistration(input: {
    response: unknown;
    challenge: string;
  }): Promise<RegisteredCredential | null>;
  /** Options for signing in. They name no account: the passkey says whose it is. */
  authenticationOptions(input?: {
    /**
     * Only these passkeys may answer: a step-up proves one person, so the
     * device offers only theirs (ADR 0086). Left out to sign in, when the
     * passkey says whose it is.
     */
    allow?: readonly Pick<Passkey, 'credentialId' | 'transports'>[];
  }): Promise<PasskeyOptions>;
  /** The credential id a sign-in response claims, unchecked, or null when it has none. */
  credentialIdOf(response: unknown): string | null;
  /**
   * Checks a sign-in response against the stored public key: it answers
   * this challenge, on one of our origins, with a valid signature, and the
   * device verified the person.
   */
  verifyAuthentication(input: {
    response: unknown;
    challenge: string;
    credential: Pick<
      Passkey,
      'credentialId' | 'publicKey' | 'signCount' | 'transports'
    >;
  }): Promise<VerifiedAssertion | null>;
}

// ── Access: roles, memberships, and which businesses a person may enter ─────

/** One business of one tenant. */
export interface BusinessScope {
  tenantId: string;
  businessId: string;
}

/**
 * Runs access work as one unit, in one of two places.
 *
 * `tenant` is inside one business: a tenant transaction on the server, where
 * row-level security shows that business's roles and memberships and no
 * other's. Called inside an open unit of work for the same business, it
 * joins it.
 *
 * `system` is outside any business: for the question that has to be
 * answered before a business is chosen, "which businesses may this person
 * enter?". Roles and memberships are invisible there.
 *
 * One cannot be opened inside the other.
 */
export interface AccessUnitOfWork {
  tenant<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
  system<T>(action: () => Promise<T>): Promise<T>;
}

/**
 * The roles of the current business. Every implementation passes
 * roleRepositoryConformance. Calls run inside AccessUnitOfWork.tenant.
 */
export interface RoleRepository {
  /** Every role of the business: built-in ones first, then by name. */
  list(): Promise<Role[]>;
  findById(roleId: string): Promise<Role | null>;
  /** The business's copy of a built-in role, or null. */
  findByKey(key: SystemRoleKey): Promise<Role | null>;
  create(role: Role): Promise<void>;
  /**
   * Saves a changed role and returns it at its next version. `role.version`
   * is the version that was read: when the stored one has moved on, or the
   * role is gone, it rejects with IDENTITY_CHANGED_MEANWHILE.
   */
  update(role: Role): Promise<Role>;
  /** Removes a role. False when the business has no such role. */
  remove(roleId: string): Promise<boolean>;
}

/**
 * The memberships of the current business. Every implementation passes
 * membershipRepositoryConformance. Calls run inside AccessUnitOfWork.tenant.
 */
export interface MembershipRepository {
  findById(membershipId: string): Promise<Membership | null>;
  /** The person's membership of this business, whatever its status, or null. */
  findByUser(userId: string): Promise<Membership | null>;
  /** Every membership of the business, removed ones included, oldest first. */
  list(): Promise<Membership[]>;
  /** How many members hold the role. Removed members do not count. */
  countWithRole(roleId: string): Promise<number>;
  /**
   * Adds a membership. Rejects with IDENTITY_MEMBER_EXISTS when the person
   * already has one in this business, whatever its status.
   */
  create(membership: Membership): Promise<void>;
  /** As RoleRepository.update: saves at the next version, or rejects when it moved. */
  update(membership: Membership): Promise<Membership>;
}

/** One line of the directory: a person, a business, and whether they may enter it. */
export interface DirectoryEntry {
  userId: string;
  tenantId: string;
  businessId: string;
  /** True while the membership is active. */
  active: boolean;
  /**
   * The membership's role requires a passkey or the authenticator app
   * (ADR 0094): the owner role, or a role marked so.
   */
  strongFactorRequired: boolean;
}

/**
 * The directory of who belongs to which business. It is the one piece of
 * access kept outside the businesses, because it answers the question asked
 * before a business is chosen. It holds no role, no permission and no
 * branch: only the link.
 *
 * `set` is called inside AccessUnitOfWork.tenant, in the same unit as the
 * membership it mirrors, so the two cannot disagree. `find` and
 * `listActive` are called inside AccessUnitOfWork.system.
 *
 * Every implementation passes membershipDirectoryConformance.
 */
export interface MembershipDirectory {
  /** Adds the line, or replaces the one for the same person and business. */
  set(entry: DirectoryEntry): Promise<void>;
  find(userId: string, businessId: string): Promise<DirectoryEntry | null>;
  /** The businesses the person may enter now. */
  listActive(userId: string): Promise<DirectoryEntry[]>;
  /**
   * Does the person hold, in any business, an active membership whose role
   * requires a passkey or the authenticator app (ADR 0094)?
   */
  requiresStrongFactor(userId: string): Promise<boolean>;
  /**
   * Every business anyone belongs to, or once did, each once, by business
   * id: the page after `afterBusinessId`, at most `limit`. For operator
   * commands that visit every business in turn (ADR 0141); never a route.
   */
  listBusinesses(input: {
    afterBusinessId?: string | null;
    limit: number;
  }): Promise<BusinessScope[]>;
}

/**
 * Ends people's sessions after a change to access (ADR 0094). Called once
 * the change has committed, in another unit of work: sessions are the
 * person's, not the business's. Never throws: a failure is reported, and
 * the rule is asked again on every request anyway.
 */
export interface MemberSessions {
  /** Ends every session of these people: their role changed. */
  endAll(userIds: readonly string[]): Promise<void>;
  /**
   * Ends every session of those of these people who have neither a
   * passkey nor the authenticator app: a role they hold was just marked.
   */
  endWhereNoStrongFactor(userIds: readonly string[]): Promise<void>;
}

/** Which products a business has. Answered by core/entitlements when it exists. */
export interface ProductEntitlements {
  enabledProducts(scope: BusinessScope): Promise<ProductKey[]>;
}

/** A change to access, for the business's audit trail. */
export interface AccessAuditEvent {
  actorUserId: string | null;
  action: 'create' | 'update' | 'delete' | 'approve' | 'reject';
  /** "core.role", "core.membership", "core.step_up"… */
  entityType: string;
  entityId: string;
  /** What changed. Ids and permission names only: never a name or a phone number. */
  details: Record<string, string | number | boolean | null | string[]>;
}

/**
 * Where changes to access are recorded. On the server this is the
 * business's audit log (core/audit). Called inside AccessUnitOfWork.tenant,
 * so the record commits with the change or not at all.
 */
export interface AccessAudit {
  record(scope: BusinessScope, event: AccessAuditEvent): Promise<void>;
}

// ── Invites ─────────────────────────────────────────────────────────────────

/**
 * The invites of the current business. Every implementation passes
 * inviteRepositoryConformance. Calls run inside AccessUnitOfWork.tenant.
 */
export interface InviteRepository {
  /**
   * Stores an invite. Rejects with IDENTITY_INVITE_EXISTS when the business
   * already has a pending invite for the same identifier.
   */
  create(invite: Invite): Promise<void>;
  findById(inviteId: string): Promise<Invite | null>;
  /** The pending invite for the identifier, expired or not, or null. */
  findPendingFor(identifier: Identifier): Promise<Invite | null>;
  /** Every invite of the business, whatever its status, newest first. */
  list(): Promise<Invite[]>;
  /** How many invites are pending and not yet expired at `now`. */
  countWaiting(now: string): Promise<number>;
  /** How many invites were made at or after `since`, whatever became of them. */
  countCreatedSince(since: string): Promise<number>;
  /** As RoleRepository.update: saves at the next version, or rejects when it moved. */
  update(invite: Invite): Promise<Invite>;
}

/** Where a token leads: a business and one of its invites. Nothing else. */
export interface InvitePointer {
  tokenHash: string;
  tenantId: string;
  businessId: string;
  inviteId: string;
}

/**
 * Finds the business an invite link belongs to. A link is opened before any
 * business is chosen, so, like the membership directory, this is kept
 * outside the businesses and holds the least that answers the question: no
 * phone number, no email, no role.
 *
 * `put` and `removeForInvite` are called inside AccessUnitOfWork.tenant, in
 * the same unit as the invite they point to. `find` is called inside
 * AccessUnitOfWork.system. A pointer only says where to look: the invite
 * itself, read inside its business, decides.
 *
 * Every implementation passes inviteTokenDirectoryConformance.
 */
export interface InviteTokenDirectory {
  /** Adds the pointer, replacing any earlier one for the same invite. */
  put(pointer: InvitePointer): Promise<void>;
  /** Removes the pointer of one of this business's invites. Does nothing when there is none. */
  removeForInvite(inviteId: string): Promise<void>;
  find(tokenHash: string): Promise<InvitePointer | null>;
}

/** The names of businesses, for messages. Answered by core/tenancy when it exists. */
export interface BusinessNames {
  /** The name the business trades under, or null when it is not known. */
  nameOf(scope: BusinessScope): Promise<string | null>;
}

// ── Approval PINs and step-up ───────────────────────────────────────────────

/**
 * The approval PINs of the current business's members. Every
 * implementation passes pinRepositoryConformance. Calls run inside
 * AccessUnitOfWork.tenant.
 *
 * Only the slow hash of a PIN is ever stored.
 */
export interface PinRepository {
  /** The member's PIN, or null when they have not set one. */
  findByMembership(membershipId: string): Promise<MemberPin | null>;
  /** The ids of the memberships that have a PIN. */
  membershipsWithPin(): Promise<string[]>;
  /** Stores a member's PIN, replacing the one they had. */
  save(pin: MemberPin): Promise<void>;
  /** Removes a member's PIN. False when they had none. */
  remove(membershipId: string): Promise<boolean>;
}

/**
 * The counts of PIN attempts in the current business: one per device and
 * one per approver. Every implementation passes
 * stepUpAttemptsConformance. Calls run inside AccessUnitOfWork.tenant.
 */
export interface StepUpAttemptsRepository {
  /**
   * The count for a device or an approver, or NO_PASSWORD_ATTEMPTS when
   * there is none. On PostgreSQL the count is locked until the unit of
   * work ends, so attempts arriving together are counted one after the
   * other.
   */
  read(subject: StepUpSubject): Promise<Attempts>;
  save(subject: StepUpSubject, attempts: Attempts): Promise<void>;
  /** Forgets the count: after a right PIN. */
  clear(subject: StepUpSubject): Promise<void>;
}

// ── The trail of an account ─────────────────────────────────────────────────

/** Something that happened to an account, for its audit trail. */
export interface AccountAuditEvent {
  /** Who did it: the account's own user, or null for the system. */
  actorUserId: string | null;
  action:
    | 'create'
    | 'update'
    | 'delete'
    | 'login'
    | 'login_failed'
    | 'logout'
    /** A step-up proved (ADR 0086). */
    | 'approve'
    /** A step-up answered wrongly. */
    | 'reject';
  /** "core.user", "core.session" or "core.passkey". */
  entityType: string;
  entityId: string | null;
  /**
   * What happened. Ids, methods and counts only: never a phone number, an
   * email, a password, a code or a token. An event cannot be removed later.
   */
  details: Record<string, string | number | boolean | null>;
}

/**
 * Where what happens to an account is recorded: signing in and out, a
 * password changed, a passkey added. These happen outside any business, so
 * they go to the account's own trail, not a business's (ADR 0023).
 *
 * Called inside IdentityUnitOfWork.run, so the record commits with the
 * change or not at all.
 */
export interface AccountAudit {
  record(userId: string, event: AccountAuditEvent): Promise<void>;
}

/**
 * Step-ups started and not yet proved (ADR 0086). Global: they belong to a
 * person, whatever business the action is in.
 */
export interface StepUpStartRepository {
  create(start: StepUpStart): Promise<void>;
  /**
   * The start, or null. On PostgreSQL its row stays locked until the unit of
   * work ends, so answers that arrive together are counted one after the
   * other.
   */
  find(id: string): Promise<StepUpStart | null>;
  /** Stores the count of wrong answers. */
  recordAnswer(id: string, answers: number): Promise<void>;
  /** Ends a start. False when it was not there. */
  remove(id: string): Promise<boolean>;
  /** Ends a person's oldest starts, so at most `keep` remain. */
  keepNewest(userId: string, keep: number): Promise<void>;
  /** How many of a person's starts sent a code at or after `since` (ISO 8601). */
  codeStartsSince(userId: string, since: string): Promise<number>;
}

/** Wrong step-up answers counted for a person, across their starts. */
export interface StepUpLockoutRepository {
  /** Read under a lock on PostgreSQL, as the password attempts are. */
  read(userId: string): Promise<Attempts>;
  save(userId: string, attempts: Attempts): Promise<void>;
}

/**
 * The fingerprint of a request, as the idempotency layer takes it: the
 * operation ("DELETE /me/passkeys/:passkeyId") and its params, query and
 * body. Core must take it exactly as the service that runs the action will.
 */
export type RequestFingerprint = (
  operation: string,
  request: { params: unknown; query: unknown; body: unknown },
) => string;

/** What a step-up token proves (ADR 0086). */
export interface StepUpTokenGrant {
  stepUpId: string;
  userId: string;
  sessionId: string;
  businessId: string | null;
  action: string;
  service: string;
  requestHash: string;
  idempotencyKey: string;
}

/**
 * The trail of a business, for the steps of confirming an action in it
 * (ADR 0086). The account's trail has them too. Called outside any unit of
 * work: it opens the business's own.
 */
export interface BusinessStepUpTrail {
  record(input: {
    userId: string;
    businessId: string;
    event: StepUpAuditEvent;
  }): Promise<void>;
}

/** A step of a step-up, for an audit trail. No code, token or password. */
export interface StepUpAuditEvent {
  actorUserId: string;
  /** Started, proved, or answered wrongly. */
  action: 'create' | 'approve' | 'reject';
  entityType: 'core.step_up';
  entityId: string;
  details: Record<string, string | number | boolean | null>;
}

/** Signs step-up tokens. */
export interface StepUpTokenIssuer {
  issue(grant: StepUpTokenGrant): Promise<{ token: string; expiresAt: string }>;
}

/**
 * People's authenticators (ADR 0087), at most one each. Global, like the
 * rest of a person's sign-in.
 */
export interface AuthenticatorRepository {
  /**
   * The person's authenticator, pending or on, or null. On PostgreSQL its
   * row stays locked until the unit of work ends, so two codes sent
   * together are judged one after the other, and one is refused as used.
   */
  find(userId: string): Promise<Authenticator | null>;
  /** Writes it, in place of any the person had. */
  save(authenticator: Authenticator): Promise<void>;
  /** False when there was none. */
  remove(userId: string): Promise<boolean>;
}

/**
 * Sign-ins waiting for their second step (ADR 0087, ADR 0088). Global,
 * like the rest of a person's sign-in. Looked up by a hash of the token,
 * never the token.
 */
export interface PendingSignInRepository {
  create(pending: PendingSignIn): Promise<void>;
  /**
   * The pending sign-in with this token hash, or null. It may be expired or
   * out of tries. On PostgreSQL its row stays locked until the unit of work
   * ends, so two answers to one second step are judged one after the other.
   */
  findByTokenHash(tokenHash: string): Promise<PendingSignIn | null>;
  /** Counts one wrong code. */
  recordCheck(id: string): Promise<void>;
  /** False when it was already gone: each one finishes a sign-in once. */
  remove(id: string): Promise<boolean>;
}

/** Which set a backup code belongs to: shown and waiting, or working. */
export type BackupCodeSet = 'pending' | 'active';

/** Backup codes, as keyed hashes, never the codes. */
export interface BackupCodeRepository {
  /** Puts a new pending set in place of any pending one. */
  prepare(userId: string, hashes: readonly string[], at: string): Promise<void>;
  /** When the pending set was made, or null when there is none. */
  pendingSince(userId: string): Promise<string | null>;
  /** The pending set becomes the working one; the old working set ends. */
  activate(userId: string): Promise<void>;
  /** Uses a working code once. False when it is not one, or was used. */
  use(userId: string, hash: string, at: string): Promise<boolean>;
  /** Working codes not yet used. */
  left(userId: string): Promise<number>;
  removeAll(userId: string): Promise<void>;
}

/** The arithmetic of RFC 6238, as a library does it (ADR 0087). */
export interface TotpEngine {
  /** A new random secret, in base32 as apps take it. */
  newSecret(): string;
  /** The otpauth:// address a QR code carries. */
  uri(input: { secret: string; issuer: string; label: string }): string;
  /**
   * The time step the code is right for, within the drift allowed, or null.
   * The caller refuses a step already used.
   */
  matchStep(input: { secret: string; code: string; at: Date }): number | null;
}

/**
 * Encrypts what must be read back, unlike a password: the authenticator's
 * secret. Keys are kept outside the database, and each sealed value says
 * which key sealed it.
 */
export interface SecretBox {
  seal(plaintext: string): SealedSecret;
  /** Throws when the key is unknown or the value was changed. */
  open(sealed: SealedSecret): string;
}

/** Makes one random backup code, canonical: upper case, no dash. */
export type BackupCodeMaker = () => string;

/**
 * Tier 2 recoveries (ADR 0087, ADR 0090). Global: they belong to a person.
 * At most one is open per person; the database enforces it.
 */
export interface RecoveryRepository {
  create(recovery: RecoveryRequest): Promise<void>;
  /**
   * The person's open recovery, or null. On PostgreSQL its row stays locked
   * until the unit of work ends, so a cancel and a completion arriving
   * together are taken one after the other.
   */
  findOpen(userId: string): Promise<RecoveryRequest | null>;
  /** The recovery whose cancel link carries this token hash, or null. Locked as findOpen. */
  findByCancelTokenHash(hash: string): Promise<RecoveryRequest | null>;
  /** When the person's last cancelled recovery was cancelled, or null. */
  lastCancelledAt(userId: string): Promise<string | null>;
  /** How many recoveries the person started at or after `since`. */
  countStartedSince(userId: string, since: string): Promise<number>;
  /**
   * Ends an open recovery. False when it was not open: someone else ended it
   * first, and nothing was changed.
   */
  end(
    id: string,
    ending: {
      status: Exclude<RecoveryStatus, 'open'>;
      at: string;
      cancelledBy: RecoveryCanceller | null;
    },
  ): Promise<boolean>;
}

/**
 * Whether a person owns a business that is open (ADR 0087): their recovery
 * waits seven days, not three. Answered by tenancy, through the assembly.
 */
export interface BusinessOwnership {
  ownsOpenBusiness(userId: string): Promise<boolean>;
}

/** A recovery as its notices describe it. */
export interface RecoveryNotice {
  recoveryId: string;
  userId: string;
  /** Every verified phone number and email of the person. */
  identifiers: readonly Identifier[];
  locale: User['locale'];
  readyAt: string;
}

/**
 * The messages a recovery sends to every phone number and email of the
 * person (ADR 0087). Called after the unit of work: a transaction does not
 * wait on a provider. A notice that cannot be sent does not undo the
 * recovery step; the step is in the account's trail either way. So these
 * must not throw: an adapter logs a failed send and carries on.
 */
export interface RecoveryNotices {
  /** A recovery started: when it will be ready, and the link to cancel it. */
  started(notice: RecoveryNotice & { cancelToken: string }): Promise<void>;
  cancelled(notice: RecoveryNotice): Promise<void>;
  /** It completed: names each passkey removed. */
  completed(
    notice: RecoveryNotice & { removedPasskeys: readonly string[] },
  ): Promise<void>;
}

/**
 * Where changes of phone number or email are kept (ADR 0092). Every
 * implementation passes identifierChangeRepositoryConformance. Calls run
 * inside IdentityUnitOfWork.run. `now` is an ISO 8601 instant: a change
 * "unsettled" at `now` is made and settles after `now`.
 */
export interface IdentifierChangeRepository {
  create(change: IdentifierChange): Promise<void>;
  /**
   * The person's unsettled change of this kind, or null. On PostgreSQL it
   * locks the person first, so two changes made at once are taken one after
   * the other and the second sees the first.
   */
  findUnsettledFor(
    userId: string,
    kind: IdentifierKind,
    now: string,
  ): Promise<IdentifierChange | null>;
  /** The unsettled change that put this phone number or email in place, or null. */
  findUnsettledTo(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null>;
  /**
   * The unsettled change that replaced this phone number or email, or null:
   * while there is one, nobody else may take it.
   */
  findUnsettledFrom(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null>;
  /** The change whose cancel link carries this token hash, or null. Locked until the unit of work ends. */
  findByCancelTokenHash(hash: string): Promise<IdentifierChange | null>;
  /**
   * Marks a made change cancelled. False when it was not "made": someone
   * cancelled it first, and nothing was changed.
   */
  cancel(id: string, at: string): Promise<boolean>;
}

/** A change of phone number or email as its notices describe it. */
export interface IdentifierChangeNotice {
  changeId: string;
  userId: string;
  /** Null when the person had none of its kind: an addition. */
  oldIdentifier: Identifier | null;
  newIdentifier: Identifier;
  /**
   * Where the notice goes: the phone number or email it replaced and the
   * person's other verified one. Never the new one, which may be an
   * attacker's.
   */
  to: readonly Identifier[];
  locale: User['locale'];
  /** Until when it can be cancelled. */
  settlesAt: string;
}

/**
 * The messages a change of phone number or email sends (ADR 0087, ADR
 * 0092). Called after the unit of work, and must not throw, as
 * RecoveryNotices.
 */
export interface IdentifierChangeNotices {
  /** A change was made: with the link that cancels it. */
  made(notice: IdentifierChangeNotice & { cancelToken: string }): Promise<void>;
  /** It was cancelled: the old one is back and every session ended. */
  cancelled(notice: IdentifierChangeNotice): Promise<void>;
}

/** What HK's security team is alerted to (ADR 0087, ADR 0090, ADR 0092). */
export type SecurityAlert =
  | {
      event: 'recovery_started';
      userId: string;
      recoveryId: string;
      /** Another recovery started within the 90 days before. */
      repeat: boolean;
    }
  | {
      event: 'recovery_cancelled';
      userId: string;
      recoveryId: string;
      by: RecoveryCanceller;
    }
  | { event: 'recovery_completed'; userId: string; recoveryId: string }
  | {
      event: 'identifier_changed';
      userId: string;
      changeId: string;
      kind: IdentifierKind;
      /** The person had none of its kind before. */
      added: boolean;
    }
  | {
      event: 'identifier_change_cancelled';
      userId: string;
      changeId: string;
      kind: IdentifierKind;
      sessionsEnded: number;
    };

/**
 * Where security alerts go. For now a warn log line that an alarm watches
 * (ADR 0090). Ids only: never a phone number, an email or a token.
 */
export interface SecurityAlerts {
  raise(alert: SecurityAlert): void;
}
