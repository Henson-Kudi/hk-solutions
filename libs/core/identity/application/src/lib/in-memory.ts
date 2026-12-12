import {
  IDENTITY_ERRORS,
  NO_PASSWORD_ATTEMPTS,
  sameIdentifier,
  statusAfterVerification,
  type Attempts,
  type Authenticator,
  type PendingSignIn,
  type Identifier,
  type IdentifierChange,
  type IdentifierKind,
  type OtpChallenge,
  type OtpPurpose,
  type Passkey,
  type PasskeyChallenge,
  type PasswordAttempts,
  type RecoveryRequest,
  type Session,
  type SessionRevokeReason,
  type SessionTokenPair,
  type StepUpStart,
  type User,
  type UserIdentifier,
} from '@hk/core/identity/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  AccountAudit,
  AccountAuditEvent,
  AuthenticatorRepository,
  BusinessOwnership,
  IdentifierChangeNotice,
  IdentifierChangeNotices,
  IdentifierChangeRepository,
  PendingSignInRepository,
  RecoveryNotice,
  RecoveryNotices,
  RecoveryRepository,
  SecurityAlert,
  SecurityAlerts,
  BackupCodeMaker,
  BackupCodeRepository,
  BackupCodeSet,
  FoundSession,
  IdentityUnitOfWork,
  NewUser,
  OtpCodec,
  OtpRepository,
  PasskeyChallengeRepository,
  PasskeyRepository,
  PasskeyVerifier,
  PasswordAttemptsRepository,
  PasswordHasher,
  RequestFingerprint,
  SecretBox,
  SessionRepository,
  StepUpLockoutRepository,
  StepUpStartRepository,
  StepUpTokenIssuer,
  TokenCodec,
  TotpEngine,
  UserRepository,
} from './ports';
import type { Passkeys } from './passkeys';
import type { SessionTokens } from './session-starter';
import type { SignInResult } from './sessions';

/** In-memory adapters and test doubles for identity. For tests and local tools. */

interface StoredUser extends User {
  passwordHash: string | null;
}

const order = (identifiers: readonly UserIdentifier[]): UserIdentifier[] =>
  [...identifiers].sort((a, b) =>
    a.kind === b.kind ? 0 : a.kind === 'phone' ? -1 : 1,
  );

const publicUser = (stored: StoredUser): User => ({
  id: stored.id,
  name: stored.name,
  locale: stored.locale,
  status: stored.status,
  identifiers: order(stored.identifiers),
  hasPassword: stored.passwordHash !== null,
  createdAt: stored.createdAt,
});

const taken = (kind: string): DomainError =>
  new DomainError(
    IDENTITY_ERRORS.IDENTIFIER_TAKEN,
    'An account with this phone number or email already exists.',
    { kind: 'conflict', details: { kind } },
  );

const userNotFound = (): DomainError =>
  new DomainError(
    IDENTITY_ERRORS.USER_NOT_FOUND,
    'The account was not found.',
    { kind: 'not-found' },
  );

export class InMemoryUserRepository implements UserRepository {
  private readonly rows = new Map<string, StoredUser>();

  private holder(identifier: Identifier): StoredUser | undefined {
    for (const row of this.rows.values()) {
      if (row.identifiers.some((item) => sameIdentifier(item, identifier))) {
        return row;
      }
    }
    return undefined;
  }

  async create(user: NewUser): Promise<User> {
    for (const identifier of user.identifiers) {
      if (this.holder(identifier)) throw taken(identifier.kind);
    }
    const stored: StoredUser = {
      id: user.id,
      name: user.name,
      locale: user.locale,
      status: 'pending',
      identifiers: user.identifiers.map((identifier) => ({
        kind: identifier.kind,
        value: identifier.value,
        verifiedAt: null,
      })),
      hasPassword: user.passwordHash !== null,
      passwordHash: user.passwordHash,
      createdAt: user.createdAt,
    };
    this.rows.set(stored.id, stored);
    return publicUser(stored);
  }

  async findById(id: string): Promise<User | null> {
    const row = this.rows.get(id);
    return row ? publicUser(row) : null;
  }

  async findByIdentifier(identifier: Identifier): Promise<User | null> {
    const row = this.holder(identifier);
    return row ? publicUser(row) : null;
  }

  async markIdentifierVerified(
    userId: string,
    identifier: Identifier,
    at: string,
  ): Promise<User> {
    const row = this.rows.get(userId);
    if (
      !row ||
      !row.identifiers.some((item) => sameIdentifier(item, identifier))
    ) {
      throw userNotFound();
    }
    const next: StoredUser = {
      ...row,
      status: statusAfterVerification(row.status),
      identifiers: row.identifiers.map((item) =>
        sameIdentifier(item, identifier)
          ? { ...item, verifiedAt: item.verifiedAt ?? at }
          : item,
      ),
    };
    this.rows.set(userId, next);
    return publicUser(next);
  }

  async releaseUnverifiedIdentifier(
    userId: string,
    identifier: Identifier,
  ): Promise<void> {
    const row = this.rows.get(userId);
    if (!row) return;
    this.rows.set(userId, {
      ...row,
      identifiers: row.identifiers.filter(
        (item) =>
          !(sameIdentifier(item, identifier) && item.verifiedAt === null),
      ),
    });
  }

  async discardPending(userId: string): Promise<void> {
    if (this.rows.get(userId)?.status === 'pending') {
      this.rows.delete(userId);
    }
  }

  async putIdentifier(
    userId: string,
    identifier: Identifier,
    at: string,
  ): Promise<void> {
    const row = this.rows.get(userId);
    if (!row) throw userNotFound();
    const holder = this.holder(identifier);
    if (holder && holder.id !== userId) throw taken(identifier.kind);
    this.rows.set(userId, {
      ...row,
      identifiers: [
        ...row.identifiers.filter((item) => item.kind !== identifier.kind),
        { kind: identifier.kind, value: identifier.value, verifiedAt: at },
      ],
    });
  }

  async removeIdentifier(userId: string, kind: IdentifierKind): Promise<void> {
    const row = this.rows.get(userId);
    if (!row) return;
    this.rows.set(userId, {
      ...row,
      identifiers: row.identifiers.filter((item) => item.kind !== kind),
    });
  }

  async passwordHashOf(userId: string): Promise<string | null> {
    return this.rows.get(userId)?.passwordHash ?? null;
  }

  async setPasswordHash(userId: string, hash: string): Promise<void> {
    const row = this.rows.get(userId);
    if (!row) throw userNotFound();
    this.rows.set(userId, { ...row, passwordHash: hash, hasPassword: true });
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): Map<string, unknown> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, unknown>): void {
    this.rows.clear();
    for (const [key, row] of snapshot) {
      this.rows.set(key, row as StoredUser);
    }
  }

  /** FOR TESTS: sets a user's status, as a platform administrator would. */
  setStatus(userId: string, status: User['status']): void {
    const row = this.rows.get(userId);
    if (row) this.rows.set(userId, { ...row, status });
  }
}

export class InMemoryOtpRepository implements OtpRepository {
  private readonly rows: OtpChallenge[] = [];

  private matches(
    row: OtpChallenge,
    identifier: Identifier,
    purpose: OtpPurpose,
  ): boolean {
    return (
      row.purpose === purpose && sameIdentifier(row.identifier, identifier)
    );
  }

  async create(challenge: OtpChallenge): Promise<void> {
    this.rows.push({ ...challenge });
  }

  async findLive(
    identifier: Identifier,
    purpose: OtpPurpose,
  ): Promise<OtpChallenge | null> {
    const live = this.rows
      .filter(
        (row) =>
          this.matches(row, identifier, purpose) && row.consumedAt === null,
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return live[0] ? { ...live[0] } : null;
  }

  async sentTimes(
    identifier: Identifier,
    purpose: OtpPurpose,
    since: string,
  ): Promise<string[]> {
    return this.rows
      .filter(
        (row) =>
          this.matches(row, identifier, purpose) && row.createdAt >= since,
      )
      .map((row) => row.createdAt);
  }

  private replace(
    id: string,
    change: (row: OtpChallenge) => OtpChallenge,
  ): void {
    const index = this.rows.findIndex((row) => row.id === id);
    const row = this.rows[index];
    if (row) this.rows[index] = change(row);
  }

  async recordAttempt(id: string): Promise<void> {
    this.replace(id, (row) => ({ ...row, attempts: row.attempts + 1 }));
  }

  async consume(id: string, at: string): Promise<void> {
    this.replace(id, (row) => ({
      ...row,
      consumedAt: row.consumedAt ?? at,
    }));
  }

  async consumeAll(
    identifier: Identifier,
    purpose: OtpPurpose,
    at: string,
  ): Promise<void> {
    for (const row of [...this.rows]) {
      if (this.matches(row, identifier, purpose) && row.consumedAt === null) {
        this.replace(row.id, (current) => ({ ...current, consumedAt: at }));
      }
    }
  }

  async discard(id: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.id === id);
    if (index >= 0) this.rows.splice(index, 1);
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): OtpChallenge[] {
    return this.rows.map((row) => ({ ...row }));
  }

  restore(snapshot: OtpChallenge[]): void {
    this.rows.length = 0;
    this.rows.push(...snapshot.map((row) => ({ ...row })));
  }

  /** FOR TESTS: every code ever stored, oldest first. */
  all(): OtpChallenge[] {
    return this.rows.map((row) => ({ ...row }));
  }
}

export class InMemorySessionRepository implements SessionRepository {
  private sessions = new Map<string, Session>();
  private pairs: SessionTokenPair[] = [];

  private found(pair: SessionTokenPair | undefined): FoundSession | null {
    const session = pair && this.sessions.get(pair.sessionId);
    return pair && session
      ? { pair: { ...pair }, session: { ...session } }
      : null;
  }

  async create(session: Session, pair: SessionTokenPair): Promise<void> {
    this.sessions.set(session.id, { ...session });
    this.pairs.push({ ...pair });
  }

  async findById(sessionId: string): Promise<Session | null> {
    const session = this.sessions.get(sessionId);
    return session ? { ...session } : null;
  }

  async findByRefreshHash(refreshHash: string): Promise<FoundSession | null> {
    return this.found(
      this.pairs.find((pair) => pair.refreshHash === refreshHash),
    );
  }

  async findByAccessHash(accessHash: string): Promise<FoundSession | null> {
    return this.found(
      this.pairs.find((pair) => pair.accessHash === accessHash),
    );
  }

  async findSuccessor(pairId: string): Promise<SessionTokenPair | null> {
    // Pairs are kept in the order they were added, so the last is the newest.
    const children = this.pairs.filter((pair) => pair.parentId === pairId);
    const newest = children[children.length - 1];
    return newest ? { ...newest } : null;
  }

  async addPair(pair: SessionTokenPair): Promise<void> {
    this.pairs.push({ ...pair });
  }

  async retirePair(pairId: string, at: string): Promise<void> {
    this.pairs = this.pairs.map((pair) =>
      pair.id === pairId ? { ...pair, rotatedAt: pair.rotatedAt ?? at } : pair,
    );
  }

  async touch(sessionId: string, at: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) this.sessions.set(sessionId, { ...session, lastUsedAt: at });
  }

  async revoke(
    sessionId: string,
    at: string,
    reason: SessionRevokeReason,
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt !== null) return false;
    this.sessions.set(sessionId, {
      ...session,
      revokedAt: at,
      revokeReason: reason,
    });
    return true;
  }

  async revokeAllForUser(
    userId: string,
    at: string,
    reason: SessionRevokeReason,
    exceptSessionId: string | null = null,
  ): Promise<number> {
    let ended = 0;
    for (const session of [...this.sessions.values()]) {
      if (session.userId !== userId || session.id === exceptSessionId) continue;
      if (await this.revoke(session.id, at, reason)) ended += 1;
    }
    return ended;
  }

  async listLiveForUser(userId: string, now: string): Promise<Session[]> {
    return [...this.sessions.values()]
      .filter(
        (session) =>
          session.userId === userId &&
          session.revokedAt === null &&
          this.pairs.some(
            (pair) =>
              pair.sessionId === session.id &&
              pair.rotatedAt === null &&
              pair.refreshExpiresAt > now,
          ),
      )
      .sort((a, b) =>
        a.lastUsedAt === b.lastUsedAt
          ? a.id < b.id
            ? 1
            : -1
          : a.lastUsedAt < b.lastUsedAt
            ? 1
            : -1,
      )
      .map((session) => ({ ...session }));
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): { sessions: Map<string, Session>; pairs: SessionTokenPair[] } {
    return { sessions: new Map(this.sessions), pairs: [...this.pairs] };
  }

  restore(snapshot: {
    sessions: Map<string, Session>;
    pairs: SessionTokenPair[];
  }): void {
    this.sessions = new Map(snapshot.sessions);
    this.pairs = [...snapshot.pairs];
  }

  /** FOR TESTS: every pair ever stored, oldest first. */
  allPairs(): SessionTokenPair[] {
    return this.pairs.map((pair) => ({ ...pair }));
  }
}

export class InMemoryPasswordAttemptsRepository implements PasswordAttemptsRepository {
  private rows = new Map<string, PasswordAttempts>();

  async read(userId: string): Promise<PasswordAttempts> {
    return { ...(this.rows.get(userId) ?? NO_PASSWORD_ATTEMPTS) };
  }

  async save(userId: string, attempts: PasswordAttempts): Promise<void> {
    this.rows.set(userId, { ...attempts });
  }

  async clear(userId: string): Promise<void> {
    this.rows.delete(userId);
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): Map<string, PasswordAttempts> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, PasswordAttempts>): void {
    this.rows = new Map(snapshot);
  }
}

export class InMemoryPasskeyRepository implements PasskeyRepository {
  private rows: Passkey[] = [];

  async create(passkey: Passkey): Promise<void> {
    if (this.rows.some((row) => row.credentialId === passkey.credentialId)) {
      throw new DomainError(
        IDENTITY_ERRORS.PASSKEY_ALREADY_REGISTERED,
        'This passkey is already registered.',
        { kind: 'conflict' },
      );
    }
    this.rows.push({ ...passkey, transports: [...passkey.transports] });
  }

  async findByCredentialId(credentialId: string): Promise<Passkey | null> {
    const row = this.rows.find((item) => item.credentialId === credentialId);
    return row ? { ...row, transports: [...row.transports] } : null;
  }

  async listForUser(userId: string): Promise<Passkey[]> {
    return this.rows
      .filter((row) => row.userId === userId)
      .sort((a, b) =>
        a.createdAt === b.createdAt
          ? a.id < b.id
            ? -1
            : 1
          : a.createdAt < b.createdAt
            ? -1
            : 1,
      )
      .map((row) => ({ ...row, transports: [...row.transports] }));
  }

  async recordUse(
    passkeyId: string,
    use: { signCount: number; backedUp: boolean; at: string },
  ): Promise<void> {
    this.rows = this.rows.map((row) =>
      row.id === passkeyId
        ? {
            ...row,
            signCount: use.signCount,
            backedUp: use.backedUp,
            lastUsedAt: use.at,
          }
        : row,
    );
  }

  async rename(
    userId: string,
    passkeyId: string,
    name: string,
  ): Promise<boolean> {
    const owned = this.rows.some(
      (row) => row.id === passkeyId && row.userId === userId,
    );
    if (!owned) return false;
    this.rows = this.rows.map((row) =>
      row.id === passkeyId ? { ...row, name } : row,
    );
    return true;
  }

  async remove(userId: string, passkeyId: string): Promise<boolean> {
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (row) => !(row.id === passkeyId && row.userId === userId),
    );
    return this.rows.length < before;
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): Passkey[] {
    return [...this.rows];
  }

  restore(snapshot: Passkey[]): void {
    this.rows = [...snapshot];
  }
}

export class InMemoryPasskeyChallengeRepository implements PasskeyChallengeRepository {
  private rows = new Map<string, PasskeyChallenge>();

  async create(challenge: PasskeyChallenge): Promise<void> {
    this.rows.set(challenge.id, { ...challenge });
  }

  async take(challengeId: string): Promise<PasskeyChallenge | null> {
    const row = this.rows.get(challengeId);
    if (!row) return null;
    this.rows.delete(challengeId);
    return { ...row };
  }

  /** A copy of everything held, for the unit of work to restore on failure. */
  snapshot(): Map<string, PasskeyChallenge> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, PasskeyChallenge>): void {
    this.rows = new Map(snapshot);
  }

  /** FOR TESTS: how many challenges are waiting. */
  size(): number {
    return this.rows.size;
  }
}

export class InMemoryStepUpStartRepository implements StepUpStartRepository {
  private rows = new Map<string, StepUpStart>();

  async create(start: StepUpStart): Promise<void> {
    this.rows.set(start.id, { ...start });
  }

  async find(id: string): Promise<StepUpStart | null> {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  async recordAnswer(id: string, answers: number): Promise<void> {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, answers });
  }

  async remove(id: string): Promise<boolean> {
    return this.rows.delete(id);
  }

  async keepNewest(userId: string, keep: number): Promise<void> {
    const own = [...this.rows.values()]
      .filter((row) => row.userId === userId)
      .sort((a, b) =>
        a.createdAt === b.createdAt
          ? a.id.localeCompare(b.id)
          : a.createdAt.localeCompare(b.createdAt),
      );
    for (const row of own.slice(0, Math.max(0, own.length - keep))) {
      this.rows.delete(row.id);
    }
  }

  async codeStartsSince(userId: string, since: string): Promise<number> {
    return [...this.rows.values()].filter(
      (row) =>
        row.userId === userId &&
        row.codeHash !== null &&
        row.createdAt >= since,
    ).length;
  }

  snapshot(): Map<string, StepUpStart> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, StepUpStart>): void {
    this.rows = new Map(snapshot);
  }

  /** FOR TESTS: every start waiting. */
  all(): StepUpStart[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
}

export class InMemoryStepUpLockoutRepository implements StepUpLockoutRepository {
  private rows = new Map<string, Attempts>();

  async read(userId: string): Promise<Attempts> {
    return { ...(this.rows.get(userId) ?? NO_PASSWORD_ATTEMPTS) };
  }

  async save(userId: string, attempts: Attempts): Promise<void> {
    this.rows.set(userId, { ...attempts });
  }

  snapshot(): Map<string, Attempts> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, Attempts>): void {
    this.rows = new Map(snapshot);
  }
}

export class InMemoryAuthenticatorRepository implements AuthenticatorRepository {
  private rows = new Map<string, Authenticator>();

  async find(userId: string): Promise<Authenticator | null> {
    const row = this.rows.get(userId);
    return row ? { ...row } : null;
  }

  async save(authenticator: Authenticator): Promise<void> {
    this.rows.set(authenticator.userId, { ...authenticator });
  }

  async remove(userId: string): Promise<boolean> {
    return this.rows.delete(userId);
  }

  snapshot(): Map<string, Authenticator> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, Authenticator>): void {
    this.rows = new Map(snapshot);
  }
}

interface StoredBackupCode {
  userId: string;
  hash: string;
  set: BackupCodeSet;
  createdAt: string;
  usedAt: string | null;
}

export class InMemoryBackupCodeRepository implements BackupCodeRepository {
  private rows: StoredBackupCode[] = [];

  async prepare(
    userId: string,
    hashes: readonly string[],
    at: string,
  ): Promise<void> {
    this.rows = this.rows.filter(
      (row) => !(row.userId === userId && row.set === 'pending'),
    );
    for (const hash of hashes) {
      this.rows.push({
        userId,
        hash,
        set: 'pending',
        createdAt: at,
        usedAt: null,
      });
    }
  }

  async pendingSince(userId: string): Promise<string | null> {
    return (
      this.rows.find((row) => row.userId === userId && row.set === 'pending')
        ?.createdAt ?? null
    );
  }

  async activate(userId: string): Promise<void> {
    this.rows = this.rows
      .filter((row) => !(row.userId === userId && row.set === 'active'))
      .map((row) =>
        row.userId === userId ? { ...row, set: 'active' as const } : row,
      );
  }

  async use(userId: string, hash: string, at: string): Promise<boolean> {
    const row = this.rows.find(
      (candidate) =>
        candidate.userId === userId &&
        candidate.set === 'active' &&
        candidate.hash === hash &&
        candidate.usedAt === null,
    );
    if (!row) return false;
    row.usedAt = at;
    return true;
  }

  async left(userId: string): Promise<number> {
    return this.rows.filter(
      (row) =>
        row.userId === userId && row.set === 'active' && row.usedAt === null,
    ).length;
  }

  async removeAll(userId: string): Promise<void> {
    this.rows = this.rows.filter((row) => row.userId !== userId);
  }

  snapshot(): StoredBackupCode[] {
    return this.rows.map((row) => ({ ...row }));
  }

  restore(snapshot: StoredBackupCode[]): void {
    this.rows = snapshot.map((row) => ({ ...row }));
  }

  /** FOR TESTS: every hash held, with its set. */
  all(): StoredBackupCode[] {
    return this.snapshot();
  }
}

export class InMemoryPendingSignInRepository implements PendingSignInRepository {
  private rows = new Map<string, PendingSignIn>();

  async create(pending: PendingSignIn): Promise<void> {
    this.rows.set(pending.id, { ...pending });
  }

  async findByTokenHash(tokenHash: string): Promise<PendingSignIn | null> {
    const row = [...this.rows.values()].find(
      (item) => item.tokenHash === tokenHash,
    );
    return row ? { ...row } : null;
  }

  async recordCheck(id: string): Promise<void> {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, checks: row.checks + 1 });
  }

  async remove(id: string): Promise<boolean> {
    return this.rows.delete(id);
  }

  snapshot(): Map<string, PendingSignIn> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, PendingSignIn>): void {
    this.rows = new Map(snapshot);
  }

  /** FOR TESTS: every pending sign-in held. */
  all(): PendingSignIn[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
}

export class InMemoryRecoveryRepository implements RecoveryRepository {
  private rows = new Map<string, RecoveryRequest>();

  async create(recovery: RecoveryRequest): Promise<void> {
    // As the database's partial unique index: one open per person.
    if (
      recovery.status === 'open' &&
      [...this.rows.values()].some(
        (row) => row.userId === recovery.userId && row.status === 'open',
      )
    ) {
      throw new Error('A recovery is already open for this person.');
    }
    this.rows.set(recovery.id, { ...recovery });
  }

  async findOpen(userId: string): Promise<RecoveryRequest | null> {
    const row = [...this.rows.values()].find(
      (item) => item.userId === userId && item.status === 'open',
    );
    return row ? { ...row } : null;
  }

  async findByCancelTokenHash(hash: string): Promise<RecoveryRequest | null> {
    const row = [...this.rows.values()].find(
      (item) => item.cancelTokenHash === hash,
    );
    return row ? { ...row } : null;
  }

  async lastCancelledAt(userId: string): Promise<string | null> {
    const times = [...this.rows.values()]
      .filter((row) => row.userId === userId && row.status === 'cancelled')
      .map((row) => row.endedAt as string)
      .sort();
    return times.at(-1) ?? null;
  }

  async countStartedSince(userId: string, since: string): Promise<number> {
    return [...this.rows.values()].filter(
      (row) => row.userId === userId && row.startedAt >= since,
    ).length;
  }

  async end(
    id: string,
    ending: Parameters<RecoveryRepository['end']>[1],
  ): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.status !== 'open') return false;
    this.rows.set(id, {
      ...row,
      status: ending.status,
      endedAt: ending.at,
      cancelledBy: ending.cancelledBy,
    });
    return true;
  }

  snapshot(): Map<string, RecoveryRequest> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, RecoveryRequest>): void {
    this.rows = new Map(snapshot);
  }

  /** FOR TESTS: every recovery held. */
  all(): RecoveryRequest[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
}

export class InMemoryIdentifierChangeRepository implements IdentifierChangeRepository {
  private rows = new Map<string, IdentifierChange>();

  private unsettled(
    now: string,
    match: (row: IdentifierChange) => boolean,
  ): IdentifierChange | null {
    const row = [...this.rows.values()]
      .filter((item) => item.status === 'made' && item.settlesAt > now)
      .filter(match)
      .sort((a, b) => (a.madeAt < b.madeAt ? 1 : -1))[0];
    return row ? { ...row } : null;
  }

  async create(change: IdentifierChange): Promise<void> {
    this.rows.set(change.id, { ...change });
  }

  async findUnsettledFor(
    userId: string,
    kind: IdentifierKind,
    now: string,
  ): Promise<IdentifierChange | null> {
    return this.unsettled(
      now,
      (row) => row.userId === userId && row.kind === kind,
    );
  }

  async findUnsettledTo(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null> {
    return this.unsettled(
      now,
      (row) =>
        row.kind === identifier.kind && row.newValue === identifier.value,
    );
  }

  async findUnsettledFrom(
    identifier: Identifier,
    now: string,
  ): Promise<IdentifierChange | null> {
    return this.unsettled(
      now,
      (row) =>
        row.kind === identifier.kind && row.oldValue === identifier.value,
    );
  }

  async findByCancelTokenHash(hash: string): Promise<IdentifierChange | null> {
    const row = [...this.rows.values()].find(
      (item) => item.cancelTokenHash === hash,
    );
    return row ? { ...row } : null;
  }

  async cancel(id: string, at: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.status !== 'made') return false;
    this.rows.set(id, { ...row, status: 'cancelled', cancelledAt: at });
    return true;
  }

  snapshot(): Map<string, IdentifierChange> {
    return new Map(this.rows);
  }

  restore(snapshot: Map<string, IdentifierChange>): void {
    this.rows = new Map(snapshot);
  }

  /** FOR TESTS: every change held. */
  all(): IdentifierChange[] {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
}

/** Notices of phone number and email changes kept in a list, FOR TESTS. */
export const createRecordingIdentifierChangeNotices =
  (): IdentifierChangeNotices & {
    sent: Array<
      | ({ kind: 'made' } & IdentifierChangeNotice & { cancelToken: string })
      | ({ kind: 'cancelled' } & IdentifierChangeNotice)
    >;
  } => {
    const sent: ReturnType<
      typeof createRecordingIdentifierChangeNotices
    >['sent'] = [];
    return {
      sent,
      made: async (notice) => {
        sent.push({ kind: 'made', ...notice });
      },
      cancelled: async (notice) => {
        sent.push({ kind: 'cancelled', ...notice });
      },
    };
  };

/** Recovery notices kept in a list, FOR TESTS. */
export const createRecordingRecoveryNotices = (): RecoveryNotices & {
  sent: Array<
    | ({ kind: 'started' } & RecoveryNotice & { cancelToken: string })
    | ({ kind: 'cancelled' } & RecoveryNotice)
    | ({ kind: 'completed' } & RecoveryNotice & {
          removedPasskeys: readonly string[];
        })
  >;
} => {
  const sent: ReturnType<typeof createRecordingRecoveryNotices>['sent'] = [];
  return {
    sent,
    started: async (notice) => {
      sent.push({ kind: 'started', ...notice });
    },
    cancelled: async (notice) => {
      sent.push({ kind: 'cancelled', ...notice });
    },
    completed: async (notice) => {
      sent.push({ kind: 'completed', ...notice });
    },
  };
};

/** Security alerts kept in a list, FOR TESTS. */
export const createRecordingSecurityAlerts = (): SecurityAlerts & {
  raised: SecurityAlert[];
} => {
  const raised: SecurityAlert[] = [];
  return { raised, raise: (alert) => raised.push(alert) };
};

/** Business ownership from a set of owners, FOR TESTS. */
export const createFakeBusinessOwnership = (
  owners: Iterable<string> = [],
): BusinessOwnership & { owners: Set<string> } => {
  const set = new Set(owners);
  return {
    owners: set,
    ownsOpenBusiness: async (userId) => set.has(userId),
  };
};

export interface InMemoryIdentityStore {
  users: InMemoryUserRepository;
  otps: InMemoryOtpRepository;
  sessions: InMemorySessionRepository;
  passwordAttempts: InMemoryPasswordAttemptsRepository;
  passkeys: InMemoryPasskeyRepository;
  passkeyChallenges: InMemoryPasskeyChallengeRepository;
  stepUpStarts: InMemoryStepUpStartRepository;
  stepUpLockouts: InMemoryStepUpLockoutRepository;
  authenticators: InMemoryAuthenticatorRepository;
  backupCodes: InMemoryBackupCodeRepository;
  pendingSignIns: InMemoryPendingSignInRepository;
  recoveries: InMemoryRecoveryRepository;
  identifierChanges: InMemoryIdentifierChangeRepository;
  unitOfWork: IdentityUnitOfWork;
}

/**
 * In-memory repositories with a unit of work that behaves like a database
 * transaction: when the action throws, everything it changed is undone. A
 * use case that relies on a change surviving an error must therefore make
 * that change in its own unit of work, exactly as on PostgreSQL.
 *
 * It is for one test at a time: it does not isolate units of work running
 * at the same moment.
 */
export const createInMemoryIdentityStore = (): InMemoryIdentityStore => {
  const users = new InMemoryUserRepository();
  const otps = new InMemoryOtpRepository();
  const sessions = new InMemorySessionRepository();
  const passwordAttempts = new InMemoryPasswordAttemptsRepository();
  const passkeys = new InMemoryPasskeyRepository();
  const passkeyChallenges = new InMemoryPasskeyChallengeRepository();
  const stepUpStarts = new InMemoryStepUpStartRepository();
  const stepUpLockouts = new InMemoryStepUpLockoutRepository();
  const authenticators = new InMemoryAuthenticatorRepository();
  const backupCodes = new InMemoryBackupCodeRepository();
  const pendingSignIns = new InMemoryPendingSignInRepository();
  const recoveries = new InMemoryRecoveryRepository();
  const identifierChanges = new InMemoryIdentifierChangeRepository();
  let depth = 0;
  const unitOfWork: IdentityUnitOfWork = {
    run: async (action) => {
      // A nested call joins the unit of work already open.
      if (depth > 0) return action();
      const before = {
        users: users.snapshot(),
        otps: otps.snapshot(),
        sessions: sessions.snapshot(),
        passwordAttempts: passwordAttempts.snapshot(),
        passkeys: passkeys.snapshot(),
        passkeyChallenges: passkeyChallenges.snapshot(),
        stepUpStarts: stepUpStarts.snapshot(),
        stepUpLockouts: stepUpLockouts.snapshot(),
        authenticators: authenticators.snapshot(),
        backupCodes: backupCodes.snapshot(),
        pendingSignIns: pendingSignIns.snapshot(),
        recoveries: recoveries.snapshot(),
        identifierChanges: identifierChanges.snapshot(),
      };
      depth += 1;
      try {
        return await action();
      } catch (error) {
        users.restore(before.users);
        otps.restore(before.otps);
        sessions.restore(before.sessions);
        passwordAttempts.restore(before.passwordAttempts);
        passkeys.restore(before.passkeys);
        passkeyChallenges.restore(before.passkeyChallenges);
        stepUpStarts.restore(before.stepUpStarts);
        stepUpLockouts.restore(before.stepUpLockouts);
        authenticators.restore(before.authenticators);
        backupCodes.restore(before.backupCodes);
        pendingSignIns.restore(before.pendingSignIns);
        recoveries.restore(before.recoveries);
        identifierChanges.restore(before.identifierChanges);
        throw error;
      } finally {
        depth -= 1;
      }
    },
  };
  return {
    users,
    otps,
    sessions,
    passwordAttempts,
    passkeys,
    passkeyChallenges,
    stepUpStarts,
    stepUpLockouts,
    authenticators,
    backupCodes,
    pendingSignIns,
    recoveries,
    identifierChanges,
    unitOfWork,
  };
};

/**
 * A stand-in password hasher, FOR TESTS ONLY. It is instant and reversible:
 * the "hash" contains the password. Production uses Argon2id.
 *
 * A hash written as `test-old-hash:<password>` also verifies, and is the
 * one it reports as needing a rehash: a stand-in for a hash made with
 * settings that have since been raised.
 */
export const insecureTestPasswordHasher: PasswordHasher = {
  hash: async (password) => `test-hash:${password}`,
  verify: async (password, hash) =>
    hash === `test-hash:${password}` || hash === `test-old-hash:${password}`,
  needsRehash: (hash) => !hash.startsWith('test-hash:'),
};

/**
 * A stand-in code maker, FOR TESTS ONLY. Codes come from a fixed list, then
 * count up, so a test knows what was "sent". The hash is not secret.
 */
export const createTestOtpCodec = (
  codes: readonly string[] = [],
): OtpCodec & { issued: string[] } => {
  const issued: string[] = [];
  let counter = 100000;
  return {
    issued,
    generate: () => {
      const code = codes[issued.length] ?? String((counter += 1));
      issued.push(code);
      return code;
    },
    hash: (code, binding) => `test-otp:${binding}:${code}`,
  };
};

/**
 * A stand-in token maker, FOR TESTS ONLY. Tokens count up, so a test can
 * tell them apart and predict them. The "hash" is the token backwards.
 */
export const createTestTokenCodec = (): TokenCodec & { issued: string[] } => {
  const issued: string[] = [];
  return {
    issued,
    generate: (kind) => {
      const token = `test-${kind}-token-${String(issued.length + 1).padStart(4, '0')}`;
      issued.push(token);
      return token;
    },
    // Reversed, so a test can check that the token itself is not stored.
    hash: (token) => `hashed:${Array.from(token).reverse().join('')}`,
  };
};

// ── A pretend WebAuthn, FOR TESTS ONLY ──────────────────────────────────────

/** The origin and site the fake verifier accepts. */
export const FAKE_PASSKEY_SITE = {
  origin: 'https://app.example.test',
  rpId: 'example.test',
} as const;

/** What the fake device returns when it registers a passkey. */
export interface FakeRegistrationResponse {
  fake: 'registration';
  credentialId: string;
  publicKey: string;
  challenge: string;
  origin: string;
  userVerified: boolean;
  signCount: number;
  multiDevice: boolean;
  backedUp: boolean;
}

/** What the fake device returns when it signs in. */
export interface FakeAuthenticationResponse {
  fake: 'authentication';
  credentialId: string;
  challenge: string;
  origin: string;
  userVerified: boolean;
  signCount: number;
  backedUp: boolean;
  /** Stands in for a signature: only the holder of the "private key" can make it. */
  signature: string;
  userId: string | null;
}

const fakeSignature = (publicKey: string, challenge: string): string =>
  `signed-with(private-of:${publicKey})-over(${challenge})`;

/**
 * A stand-in for a person's device, FOR TESTS ONLY. It "holds" one passkey
 * and answers challenges the way a real authenticator would, minus the
 * cryptography. Fields are public so a test can make it misbehave.
 */
export class FakePasskeyDevice {
  origin: string = FAKE_PASSKEY_SITE.origin;
  userVerified = true;
  signCount = 0;
  /** True for a device that counts its uses, as security keys do. */
  counts = false;
  multiDevice = true;
  backedUp = true;
  userId: string | null = null;

  constructor(readonly credentialId: string) {}

  get publicKey(): string {
    return `public-key-of-${this.credentialId}`;
  }

  /** Answers a registration challenge. `options` is what the server sent. */
  register(
    options: Readonly<Record<string, unknown>>,
  ): FakeRegistrationResponse {
    const user = options['user'] as { id?: string } | undefined;
    this.userId = user?.id ?? null;
    return {
      fake: 'registration',
      credentialId: this.credentialId,
      publicKey: this.publicKey,
      challenge: String(options['challenge']),
      origin: this.origin,
      userVerified: this.userVerified,
      signCount: this.signCount,
      multiDevice: this.multiDevice,
      backedUp: this.backedUp,
    };
  }

  /** Answers a sign-in challenge. */
  authenticate(
    options: Readonly<Record<string, unknown>>,
  ): FakeAuthenticationResponse {
    if (this.counts) this.signCount += 1;
    const challenge = String(options['challenge']);
    return {
      fake: 'authentication',
      credentialId: this.credentialId,
      challenge,
      origin: this.origin,
      userVerified: this.userVerified,
      signCount: this.signCount,
      backedUp: this.backedUp,
      signature: fakeSignature(this.publicKey, challenge),
      userId: this.userId,
    };
  }
}

/**
 * A stand-in WebAuthn verifier, FOR TESTS ONLY. It applies the same checks
 * as the real one (challenge, origin, user verification, signature) to the
 * responses of FakePasskeyDevice. It proves nothing about real passkeys;
 * the real verifier has its own tests against a software authenticator.
 */
export const createFakePasskeyVerifier = (): PasskeyVerifier & {
  /** How many challenges it has made. */
  issued: string[];
} => {
  const issued: string[] = [];
  const nextChallenge = (): string => {
    const challenge = `fake-challenge-${String(issued.length + 1).padStart(4, '0')}`;
    issued.push(challenge);
    return challenge;
  };
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null;

  return {
    issued,
    registrationOptions: async (input) => {
      const challenge = nextChallenge();
      return {
        challenge,
        options: {
          challenge,
          rp: { id: FAKE_PASSKEY_SITE.rpId, name: 'Fake' },
          user: {
            id: input.userId,
            name: input.userName,
            displayName: input.displayName,
          },
          excludeCredentials: input.exclude.map((item) => ({
            id: item.credentialId,
            transports: [...item.transports],
          })),
          authenticatorSelection: {
            residentKey: 'required',
            userVerification: 'required',
          },
        },
      };
    },
    verifyRegistration: async ({ response, challenge }) => {
      if (!isObject(response) || response['fake'] !== 'registration') {
        return null;
      }
      const sent = response as unknown as FakeRegistrationResponse;
      if (
        sent.challenge !== challenge ||
        sent.origin !== FAKE_PASSKEY_SITE.origin ||
        sent.userVerified !== true ||
        typeof sent.credentialId !== 'string' ||
        sent.publicKey !== `public-key-of-${sent.credentialId}`
      ) {
        return null;
      }
      return {
        credentialId: sent.credentialId,
        publicKey: sent.publicKey,
        signCount: sent.signCount,
        transports: ['internal'],
        multiDevice: sent.multiDevice,
        backedUp: sent.backedUp,
      };
    },
    authenticationOptions: async (input) => {
      const challenge = nextChallenge();
      return {
        challenge,
        options: {
          challenge,
          rpId: FAKE_PASSKEY_SITE.rpId,
          userVerification: 'required',
          ...(input?.allow === undefined
            ? {}
            : {
                allowCredentials: input.allow.map((passkey) => ({
                  id: passkey.credentialId,
                })),
              }),
        },
      };
    },
    credentialIdOf: (response) =>
      isObject(response) && typeof response['credentialId'] === 'string'
        ? response['credentialId']
        : null,
    verifyAuthentication: async ({ response, challenge, credential }) => {
      if (!isObject(response) || response['fake'] !== 'authentication') {
        return null;
      }
      const sent = response as unknown as FakeAuthenticationResponse;
      if (
        sent.credentialId !== credential.credentialId ||
        sent.challenge !== challenge ||
        sent.origin !== FAKE_PASSKEY_SITE.origin ||
        sent.userVerified !== true ||
        sent.signature !== fakeSignature(credential.publicKey, challenge)
      ) {
        return null;
      }
      return {
        signCount: sent.signCount,
        backedUp: sent.backedUp,
        userId: sent.userId,
      };
    },
  };
};

/** An account audit sink that remembers what it was given, FOR TESTS. */
export const createRecordingAccountAudit = (): AccountAudit & {
  events: (AccountAuditEvent & { userId: string })[];
} => {
  const events: (AccountAuditEvent & { userId: string })[] = [];
  return {
    events,
    record: async (userId, event) => {
      events.push({ ...event, userId });
    },
  };
};

/**
 * Step-up's signing and fingerprint, FOR TESTS that assemble core but do not
 * test step-up (ADR 0086). The token is not signed: no route would take it.
 */
export const testStepUpSigning = {
  tokens: {
    issue: async () => ({
      token: 'unsigned-test-step-up-token',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    }),
  } satisfies StepUpTokenIssuer,
  fingerprint: ((operation, request) =>
    JSON.stringify([operation, request])) satisfies RequestFingerprint,
};

/**
 * A stand-in for the TOTP arithmetic, FOR TESTS ONLY: codes follow from the
 * secret and the time step by a rule anyone can work out, so a test can
 * "read the app" with `codeAt`. The real engine, and RFC 6238's own test
 * vectors, are in core/identity/infra-totp.
 */
export const createTestTotpEngine = (): TotpEngine & {
  codeAt(secret: string, at: Date): string;
} => {
  let made = 0;
  const stepOf = (at: Date): number => Math.floor(at.getTime() / 30_000);
  const seedOf = (secret: string): number =>
    [...secret].reduce(
      (sum, char) => (sum * 31 + char.charCodeAt(0)) % 999_983,
      7,
    );
  const codeFor = (secret: string, step: number): string =>
    String((seedOf(secret) * 7_919 + step * 104_729) % 1_000_000).padStart(
      6,
      '0',
    );
  return {
    newSecret: () => `TESTSECRET${String((made += 1)).padStart(22, 'A')}`,
    uri: ({ secret, issuer, label }) =>
      `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`,
    matchStep: ({ secret, code, at }) => {
      for (const step of [stepOf(at) - 1, stepOf(at), stepOf(at) + 1]) {
        if (codeFor(secret, step) === code) return step;
      }
      return null;
    },
    codeAt: (secret, at) => codeFor(secret, stepOf(at)),
  };
};

/**
 * A stand-in for the secret box, FOR TESTS ONLY: it hides nothing. The real
 * one, AES-256-GCM, is in core/identity/infra-totp.
 */
export const testSecretBox: SecretBox = {
  seal: (plaintext) => ({ ciphertext: `sealed:${plaintext}`, keyId: 'test' }),
  open: (sealed) => {
    if (sealed.keyId !== 'test' || !sealed.ciphertext.startsWith('sealed:')) {
      throw new Error('This test secret box did not seal that.');
    }
    return sealed.ciphertext.slice('sealed:'.length);
  },
};

/** Backup codes in a known order, FOR TESTS ONLY. */
export const createTestBackupCodeMaker = (): BackupCodeMaker & {
  made: string[];
} => {
  const made: string[] = [];
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const maker = (() => {
    const n = made.length;
    const code = Array.from(
      { length: 10 },
      (_, i) => alphabet[(n * 7 + i * 3) % alphabet.length],
    ).join('');
    made.push(code);
    return code;
  }) as BackupCodeMaker & { made: string[] };
  maker.made = made;
  return maker;
};

/**
 * FOR TESTS: the session a sign-in started. Fails when the sign-in asked
 * for a second step instead.
 */
export const tokensOf = (result: SignInResult): SessionTokens => {
  if (result.outcome !== 'signed_in') {
    throw new Error('the sign-in asked for a second step');
  }
  return {
    userId: result.userId,
    sessionId: result.sessionId,
    accessToken: result.accessToken,
    accessExpiresAt: result.accessExpiresAt,
    refreshToken: result.refreshToken,
    refreshExpiresAt: result.refreshExpiresAt,
  };
};

/**
 * Strong factors for tests (ADR 0094): the people in `setupOnly` may only
 * set one up, and the people in `required` must keep one. Nobody, unless
 * a test adds someone. `heldNow` asks the test's own repositories, when
 * given; without them it says nothing is held.
 */
export const createFixedStrongFactors = (
  sets: { setupOnly?: Set<string>; required?: Set<string> } = {},
  held?: {
    passkeys: Pick<PasskeyRepository, 'listForUser'>;
    authenticators: Pick<AuthenticatorRepository, 'find'>;
  },
) => {
  const setupOnly = sets.setupOnly ?? new Set<string>();
  const required = sets.required ?? new Set<string>();
  return {
    setupOnly,
    required,
    isSetupOnly: async (userId: string) => setupOnly.has(userId),
    isRequired: async (userId: string) => required.has(userId),
    heldNow: async (userId: string) => ({
      passkeyIds: held
        ? (await held.passkeys.listForUser(userId)).map((passkey) => passkey.id)
        : [],
      hasAuthenticator: held
        ? (await held.authenticators.find(userId))?.status === 'active'
        : false,
    }),
  };
};

/**
 * Gives a person a passkey on a fake device, FOR TESTS ONLY: an owner must
 * have one, or the authenticator, before they can open a business
 * (ADR 0094). The passkeys must have been made with the fake verifier.
 */
export const giveFakePasskey = async (
  passkeys: Pick<Passkeys, 'beginRegistration' | 'finishRegistration'> | null,
  userId: string,
): Promise<FakePasskeyDevice> => {
  if (!passkeys) throw new Error('passkeys are off');
  const ceremony = await passkeys.beginRegistration({ userId });
  const device = new FakePasskeyDevice(`credential-${ceremony.challengeId}`);
  await passkeys.finishRegistration({
    userId,
    challengeId: ceremony.challengeId,
    response: device.register(ceremony.options),
  });
  return device;
};
