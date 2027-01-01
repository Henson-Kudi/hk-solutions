import {
  PASSKEYS_OFF,
  REFRESH_COOKIE_MISSING,
  type CodeRequest,
  type CodeSent,
  type CookieCodeVerified,
  type CookieSessionTokens,
  type CookieSignInResult,
  type FinishSignInRequest,
  type PasskeyCeremony,
  type ResetPasswordRequest,
  type SignInWithCodeRequest,
  type SignInWithPasskeyRequest,
  type SignInWithPasswordRequest,
  type SignUpRequest,
  type SignedUp,
  type VerifyCodeRequest,
} from '@hk/contracts/core-api';
import type { ProblemBody } from '@hk/client/forms';
import { AuthProblem, AuthUnreachable } from './auth-errors';
import type { AuthPort } from './auth-port';

/** A person the fake knows. Every value is made up. */
export interface FakeAccount {
  readonly name: string;
  /** A phone number in international form, or an email. */
  readonly identifier: string;
  readonly password?: string;
  /** A person with an authenticator: the code it shows (ADR 0088). */
  readonly authenticatorCode?: string;
  /** With an authenticator: a backup code that works once. */
  readonly backupCode?: string;
  /** Has no strong factor yet, and must set one up (ADR 0094). */
  readonly setupRequired?: boolean;
  /** The id of the passkey the device answers with. */
  readonly passkeyId?: string;
}

export interface FakeAuthOptions {
  readonly accounts?: readonly FakeAccount[];
  /** The code every message "sends". */
  readonly code?: string;
  /** False: a deployment with passkeys off (ADR 0085). */
  readonly passkeys?: boolean;
  readonly accessTtlMs?: number;
  /** Each answer waits this long: for loading states in stories. */
  readonly latencyMs?: number;
  readonly now?: () => number;
}

export const FAKE_CODE = '246810';

interface FakeSession {
  readonly id: string;
  readonly userId: string;
  access: string;
  refresh: string;
  ended: boolean;
}

/** A sign-up waiting for its codes: the phone's first, then the email's. */
interface Pending {
  readonly userId: string;
  readonly identifier: string;
  readonly name: string;
  readonly password?: string;
  /** The email, when the phone is verified first. */
  readonly then?: string;
}

const problem = (status: number, code: string): AuthProblem =>
  new AuthProblem({ status, code });

const kindOf = (identifier: string): 'phone' | 'email' =>
  identifier.includes('@') ? 'email' : 'phone';

/** "+237•••••001", "a•••@example.com": as core shows where a code went. */
const masked = (identifier: string): string =>
  kindOf(identifier) === 'email'
    ? `${identifier.slice(0, 1)}•••${identifier.slice(identifier.indexOf('@'))}`
    : `${identifier.slice(0, 4)}•••••${identifier.slice(-3)}`;

/**
 * Core and the gateway in memory, for tests and stories (ADR 0132). It
 * answers as they do: the same codes and statuses, no sign of whether an
 * identifier has an account, a refresh token that works once and kills the
 * access token before it (ADR 0017), and the refresh token kept in a
 * "cookie" the caller never sees (ADR 0131).
 *
 * One fake is one browser: stores made over the same fake are tabs.
 */
export class FakeAuth implements AuthPort {
  /** The methods called, in order: no values, as the logs would have. */
  readonly calls: (keyof AuthPort)[] = [];
  private readonly accounts: Map<string, FakeAccount & { userId: string }>;
  private readonly code: string;
  private readonly passkeys: boolean;
  private readonly accessTtlMs: number;
  private readonly latencyMs: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, FakeSession>();
  private readonly usedBackupCodes = new Set<string>();
  private readonly secondSteps = new Map<
    string,
    { userId: string; expiresAt: number }
  >();
  private readonly pending = new Map<string, Pending>();
  private readonly failures = new Map<keyof AuthPort, Error[]>();
  private cookie: string | null = null;
  private counter = 0;

  constructor(options: FakeAuthOptions = {}) {
    this.code = options.code ?? FAKE_CODE;
    this.passkeys = options.passkeys ?? true;
    this.accessTtlMs = options.accessTtlMs ?? 15 * 60_000;
    this.latencyMs = options.latencyMs ?? 0;
    this.now = options.now ?? Date.now;
    this.accounts = new Map(
      (options.accounts ?? []).map((account) => [
        account.identifier,
        { ...account, userId: this.id() },
      ]),
    );
  }

  /**
   * The next call of this method fails: with this problem, or with no
   * answer at all.
   */
  failNext(method: keyof AuthPort, failure: ProblemBody | 'unreachable'): void {
    const error =
      failure === 'unreachable'
        ? new AuthUnreachable()
        : new AuthProblem(failure);
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  /** Core ends every session: a password change on another device. */
  endEverySession(): void {
    for (const session of this.sessions.values()) session.ended = true;
  }

  /** Whether core would take this access token now. */
  isLive(accessToken: string): boolean {
    return [...this.sessions.values()].some(
      (session) => !session.ended && session.access === accessToken,
    );
  }

  /** Whether the browser holds a refresh cookie. */
  get hasCookie(): boolean {
    return this.cookie !== null;
  }

  async signUp(request: SignUpRequest): Promise<SignedUp> {
    await this.answer('signUp');
    const identifier = request.phone ?? request.email;
    if (!identifier) throw problem(422, 'IDENTITY_IDENTIFIER_REQUIRED');
    for (const given of [request.phone, request.email])
      if (given && this.accounts.has(given))
        throw problem(409, 'IDENTITY_IDENTIFIER_TAKEN');
    const userId = this.id();
    this.pending.set(identifier, {
      userId,
      identifier,
      name: request.name,
      ...(request.password ? { password: request.password } : {}),
      ...(request.phone && request.email ? { then: request.email } : {}),
    });
    return {
      userId,
      codeSent: this.sent(identifier, request.preferredChannel),
    };
  }

  /** As core: the last code verified signs the person in (ADR 0133). */
  async verifyCode(request: VerifyCodeRequest): Promise<CookieCodeVerified> {
    await this.answer('verifyCode');
    const found = this.pending.get(request.identifier);
    if (!found || request.code !== this.code)
      throw problem(422, 'IDENTITY_OTP_INVALID');
    this.pending.delete(request.identifier);
    const account = {
      name: found.name,
      identifier: found.identifier,
      ...(found.password ? { password: found.password } : {}),
      userId: found.userId,
    };
    this.accounts.set(found.identifier, account);
    if (found.then !== undefined) {
      const { then, ...rest } = found;
      this.pending.set(then, { ...rest, identifier: then });
      return {
        outcome: 'next_code',
        userId: found.userId,
        complete: false,
        codeSent: this.sent(then, null),
      };
    }
    return {
      ...this.startSession(found.userId),
      outcome: 'signed_in',
      complete: true,
      codeSent: null,
    };
  }

  async resendCode(request: CodeRequest): Promise<CodeSent> {
    await this.answer('resendCode');
    return this.sent(request.identifier, request.channel);
  }

  async signInWithPassword(
    request: SignInWithPasswordRequest,
  ): Promise<CookieSignInResult> {
    await this.answer('signInWithPassword');
    const account = this.accounts.get(request.identifier);
    if (!account?.password || account.password !== request.password)
      throw problem(401, 'IDENTITY_CREDENTIALS_INVALID');
    return this.firstStep(account);
  }

  async requestSignInCode(request: CodeRequest): Promise<CodeSent> {
    await this.answer('requestSignInCode');
    // Said the same whether or not anyone holds the identifier.
    return this.sent(request.identifier, request.channel);
  }

  async signInWithCode(
    request: SignInWithCodeRequest,
  ): Promise<CookieSignInResult> {
    await this.answer('signInWithCode');
    const account = this.accounts.get(request.identifier);
    if (!account || request.code !== this.code)
      throw problem(422, 'IDENTITY_OTP_INVALID');
    return this.firstStep(account);
  }

  async passkeySignInOptions(): Promise<PasskeyCeremony> {
    await this.answer('passkeySignInOptions');
    if (!this.passkeys) throw problem(404, PASSKEYS_OFF);
    return {
      challengeId: this.id(),
      options: { challenge: 'fake-challenge', userVerification: 'required' },
      expiresAt: new Date(this.now() + 5 * 60_000).toISOString(),
    };
  }

  async signInWithPasskey(
    request: SignInWithPasskeyRequest,
  ): Promise<CookieSignInResult> {
    await this.answer('signInWithPasskey');
    if (!this.passkeys) throw problem(404, PASSKEYS_OFF);
    const account = [...this.accounts.values()].find(
      (candidate) =>
        candidate.passkeyId !== undefined &&
        candidate.passkeyId === request.response['id'],
    );
    if (!account) throw problem(422, 'IDENTITY_PASSKEY_INVALID');
    // A passkey is a strong factor: no second step, no setup.
    return { ...this.startSession(account.userId), outcome: 'signed_in' };
  }

  async finishSignIn(
    request: FinishSignInRequest,
  ): Promise<CookieSessionTokens> {
    await this.answer('finishSignIn');
    const step = this.secondSteps.get(request.token);
    if (!step) throw problem(422, 'IDENTITY_SECOND_STEP_INVALID');
    if (step.expiresAt <= this.now()) {
      this.secondSteps.delete(request.token);
      throw problem(422, 'IDENTITY_SECOND_STEP_EXPIRED');
    }
    const account = [...this.accounts.values()].find(
      (candidate) => candidate.userId === step.userId,
    );
    const backup =
      account?.backupCode !== undefined &&
      !this.usedBackupCodes.has(account.backupCode) &&
      request.code === account.backupCode;
    if (!backup && request.code !== account?.authenticatorCode)
      throw problem(422, 'IDENTITY_SECOND_STEP_INVALID');
    if (backup) this.usedBackupCodes.add(request.code);
    this.secondSteps.delete(request.token);
    return this.startSession(step.userId);
  }

  async refresh(): Promise<CookieSessionTokens> {
    // The browser sends the cookie it holds when the request leaves.
    const sent = this.cookie;
    await this.answer('refresh');
    if (sent === null) throw problem(401, REFRESH_COOKIE_MISSING);
    const session = [...this.sessions.values()].find(
      (candidate) => candidate.refresh === sent,
    );
    if (!session || session.ended) {
      if (this.cookie === sent) this.cookie = null;
      throw problem(401, 'IDENTITY_SESSION_INVALID');
    }
    // Rotation: the old pair, access token too, stops working at once.
    session.access = `access-${this.next()}`;
    session.refresh = `refresh-${this.next()}`;
    this.cookie = session.refresh;
    return this.tokensOf(session);
  }

  async signOut(accessToken: string): Promise<void> {
    await this.answer('signOut');
    const session = [...this.sessions.values()].find(
      (candidate) => !candidate.ended && candidate.access === accessToken,
    );
    if (!session) throw problem(401, 'IDENTITY_SESSION_INVALID');
    session.ended = true;
    this.cookie = null;
  }

  async requestPasswordReset(request: CodeRequest): Promise<CodeSent> {
    await this.answer('requestPasswordReset');
    return this.sent(request.identifier, request.channel);
  }

  async resetPassword(request: ResetPasswordRequest): Promise<void> {
    await this.answer('resetPassword');
    const account = this.accounts.get(request.identifier);
    if (!account || request.code !== this.code)
      throw problem(422, 'IDENTITY_OTP_INVALID');
    if (account.authenticatorCode !== undefined) {
      if (request.secondStepCode === undefined)
        throw problem(422, 'IDENTITY_SECOND_STEP_REQUIRED');
      if (request.secondStepCode !== account.authenticatorCode)
        throw problem(422, 'IDENTITY_SECOND_STEP_INVALID');
    }
    this.accounts.set(request.identifier, {
      ...account,
      password: request.newPassword,
    });
    // A reset ends every session of the person.
    for (const session of this.sessions.values())
      if (session.userId === account.userId) session.ended = true;
  }

  private firstStep(
    account: FakeAccount & { userId: string },
  ): CookieSignInResult {
    if (account.authenticatorCode !== undefined) {
      const token = `second-${this.next()}`;
      const expiresAt = this.now() + 5 * 60_000;
      this.secondSteps.set(token, { userId: account.userId, expiresAt });
      return {
        outcome: 'second_step',
        secondStep: {
          token,
          expiresAt: new Date(expiresAt).toISOString(),
          methods: ['authenticator', 'backup_code'],
        },
      };
    }
    return {
      ...this.startSession(account.userId),
      outcome: account.setupRequired ? 'setup_required' : 'signed_in',
    };
  }

  private startSession(userId: string): CookieSessionTokens {
    const session: FakeSession = {
      id: this.id(),
      userId,
      access: `access-${this.next()}`,
      refresh: `refresh-${this.next()}`,
      ended: false,
    };
    this.sessions.set(session.id, session);
    this.cookie = session.refresh;
    return this.tokensOf(session);
  }

  private tokensOf(session: FakeSession): CookieSessionTokens {
    return {
      userId: session.userId,
      sessionId: session.id,
      accessToken: session.access,
      accessExpiresAt: new Date(this.now() + this.accessTtlMs).toISOString(),
      refreshExpiresAt: new Date(
        this.now() + 30 * 24 * 60 * 60_000,
      ).toISOString(),
    };
  }

  private sent(identifier: string, channel?: CodeSent['channel'] | null) {
    const kind = kindOf(identifier);
    return {
      kind,
      destination: masked(identifier),
      channel: channel ?? (kind === 'email' ? 'email' : 'sms'),
      expiresAt: new Date(this.now() + 10 * 60_000).toISOString(),
    } satisfies CodeSent;
  }

  /** Records the call, waits, and fails if a failure was set for it. */
  private async answer(method: keyof AuthPort): Promise<void> {
    this.calls.push(method);
    if (this.latencyMs > 0)
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const queued = this.failures.get(method);
    const failure = queued?.shift();
    if (failure) throw failure;
  }

  private next(): number {
    this.counter += 1;
    return this.counter;
  }

  /** A made-up UUID, in order, so tests read the same each run. */
  private id(): string {
    return `00000000-0000-4000-8000-${String(this.next()).padStart(12, '0')}`;
  }
}
