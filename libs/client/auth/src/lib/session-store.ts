import type {
  CookieSessionTokens,
  CookieSignInResult,
  FinishSignInRequest,
  SignInWithCodeRequest,
  SignInWithPasskeyRequest,
  SignInWithPasswordRequest,
  CodeSent,
  VerifyCodeRequest,
} from '@hk/contracts/core-api';
import { endsSession, refreshRefused } from './auth-errors';
import type { AuthPort } from './auth-port';
import {
  createSyncBus,
  type EndedReason,
  type SessionGrant,
  type SessionSync,
  type SyncMessage,
} from './session-sync';

/** Why nobody is signed in. */
export type SignedOutReason =
  /** There was no session to start with. */
  | 'no_session'
  /** The person signed out, here or in another tab. */
  | 'signed_out'
  /** Core ended it: signed out elsewhere, a password change, a recovery. */
  | 'ended';

/** What the screens see. The access token is not part of it. */
export type SessionState =
  | {
      readonly status: 'starting';
      /** The first attempt found no network; it is being tried again. */
      readonly retrying: boolean;
    }
  | { readonly status: 'signed_out'; readonly reason: SignedOutReason }
  | {
      readonly status: 'signed_in';
      readonly userId: string;
      readonly sessionId: string;
      /** It may only set up a passkey or the app, or sign out (ADR 0094). */
      readonly setupRequired: boolean;
    };

export type SecondStep = Extract<
  CookieSignInResult,
  { outcome: 'second_step' }
>['secondStep'];

/** Where a sign-in got to. */
export type SignInStep =
  | { readonly outcome: 'signed_in' | 'setup_required' }
  | { readonly outcome: 'second_step'; readonly secondStep: SecondStep };

/**
 * Where a sign-up stands after a code (ADR 0133): the email's code to enter
 * next, signed in, or verified without a session, which sends the person to
 * sign in.
 */
export type SignUpStep =
  | { readonly outcome: 'next_code'; readonly codeSent: CodeSent }
  | { readonly outcome: 'signed_in' | 'setup_required' }
  | { readonly outcome: 'verified' };

export interface SessionStoreOptions {
  readonly port: AuthPort;
  /** The other tabs. Without it the store is alone, as on desktop. */
  readonly sync?: SessionSync;
  readonly now?: () => number;
  /** How long a new tab waits for another to share its token. */
  readonly askMs?: number;
}

/** A token is refreshed this long before it expires. */
export const REFRESH_LEAD_MS = 60_000;
/** A token with less than this left is refreshed before it is used. */
export const MIN_LEFT_MS = 5_000;
/**
 * A token taken this recently counts as live whatever the device's clock
 * says, and no refresh comes sooner after one. A clock set fast would
 * otherwise make every token look expired and refresh without end.
 */
export const TRUST_NEW_TOKEN_MS = 30_000;
/** The waits before each try again when no answer came. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const;

function grantOf(
  tokens: CookieSessionTokens,
  setupRequired: boolean,
): SessionGrant {
  return {
    userId: tokens.userId,
    sessionId: tokens.sessionId,
    accessToken: tokens.accessToken,
    accessExpiresAt: tokens.accessExpiresAt,
    setupRequired,
  };
}

/**
 * A person's session in a client (ADR 0132): the access token in memory
 * only, a refresh a minute before it expires, and the same session in
 * every tab.
 *
 * The screens read its state with useSession; the data client (row 4.2)
 * asks it for the token with accessToken, and after a 401 with renew.
 */
export class SessionStore {
  readonly port: AuthPort;
  private readonly sync: SessionSync;
  private readonly now: () => number;
  private readonly askMs: number;
  private readonly listeners = new Set<() => void>();
  private readonly stopListening: () => void;

  private state: SessionState = { status: 'starting', retrying: false };
  private grant: SessionGrant | null = null;
  private takenAt = 0;
  /** Counts the tokens taken: a refresh that waited can see one came. */
  private version = 0;
  /**
   * Counts sign-ins and sign-outs: an answer to a refresh sent before one
   * is stale, and dropped.
   */
  private epoch = 0;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private started: Promise<void> | null = null;
  private inflight: Promise<SessionGrant | null> | null = null;
  private onTaken: (() => void) | null = null;

  constructor(options: SessionStoreOptions) {
    this.port = options.port;
    this.sync = options.sync ?? createSyncBus().join();
    this.now = options.now ?? Date.now;
    this.askMs = options.askMs ?? 150;
    this.stopListening = this.sync.listen((message) => this.hear(message));
  }

  readonly getState = (): SessionState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Finds the session, once: from another tab, or by a refresh with the
   * cookie. Resolves after the first try; when no answer came it goes on
   * trying in the background.
   */
  start(): Promise<void> {
    this.started ??= this.begin();
    return this.started;
  }

  /** The access token to send, refreshed first if it is about to expire. */
  async accessToken(): Promise<string | null> {
    if (!this.inflight && this.grant && this.isFresh(MIN_LEFT_MS))
      return this.grant.accessToken;
    if (this.signedOut()) return null;
    await this.start();
    if (this.inflight) await this.inflight.catch(() => undefined);
    if (this.grant && this.isFresh(MIN_LEFT_MS)) return this.grant.accessToken;
    // The start, or the refresh waited for, may have ended it.
    if (this.signedOut()) return null;
    const next = await this.refreshGrant();
    return next?.accessToken ?? null;
  }

  /**
   * After a call answered 401 with this token: another tab or device
   * refreshed, or the session ended. Null when it is over.
   */
  async renew(rejected: string): Promise<string | null> {
    const held = this.grant;
    if (held && held.accessToken !== rejected) return held.accessToken;
    if (this.state.status === 'signed_out') return null;
    const next = await this.refreshGrant();
    return next?.accessToken ?? null;
  }

  signInWithPassword(request: SignInWithPasswordRequest): Promise<SignInStep> {
    return this.port.signInWithPassword(request).then(this.signedIn);
  }

  signInWithCode(request: SignInWithCodeRequest): Promise<SignInStep> {
    return this.port.signInWithCode(request).then(this.signedIn);
  }

  signInWithPasskey(request: SignInWithPasskeyRequest): Promise<SignInStep> {
    return this.port.signInWithPasskey(request).then(this.signedIn);
  }

  /** A sign-up's code. Its last one signs the person in, as a sign-in does. */
  async verifySignUp(request: VerifyCodeRequest): Promise<SignUpStep> {
    const result = await this.port.verifyCode(request);
    if (result.outcome === 'next_code')
      return { outcome: 'next_code', codeSent: result.codeSent };
    if (result.outcome === 'verified') return { outcome: 'verified' };
    this.epoch += 1;
    this.take(grantOf(result, result.outcome === 'setup_required'), true);
    return { outcome: result.outcome };
  }

  /** The second step always starts a full session (ADR 0088). */
  finishSignIn(request: FinishSignInRequest): Promise<SignInStep> {
    return this.port
      .finishSignIn(request)
      .then((tokens) => this.signedIn({ ...tokens, outcome: 'signed_in' }));
  }

  /**
   * Whether the session may only set up a strong factor. A refresh does not
   * say, so a session found at start counts as full until the data client
   * meets IDENTITY_STRONG_FACTOR_REQUIRED and says so here.
   */
  setSetupRequired(required: boolean): void {
    const held = this.grant;
    if (!held || held.setupRequired === required) return;
    this.take({ ...held, setupRequired: required }, true, this.takenAt);
  }

  /** For the data client (TokenSource): core said a strong factor comes first. */
  strongFactorRequired(): void {
    this.setSetupRequired(true);
  }

  /**
   * Ends the session in every tab at once, then tells core. `ended` is false
   * when core could not be told: on the web the cookie then still holds the
   * session, and the next page load would find it.
   */
  async signOut(): Promise<{ readonly ended: boolean }> {
    if (this.inflight) await this.inflight.catch(() => undefined);
    const token = this.grant?.accessToken;
    this.end('signed_out', true);
    if (token === undefined) return { ended: false };
    try {
      await this.port.signOut(token);
      return { ended: true };
    } catch (thrown) {
      // A 401: the session was already over.
      return { ended: endsSession(thrown) };
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.stopListening();
    this.sync.close();
    this.listeners.clear();
  }

  private readonly signedIn = (result: CookieSignInResult): SignInStep => {
    if (result.outcome === 'second_step')
      return { outcome: 'second_step', secondStep: result.secondStep };
    this.epoch += 1;
    this.take(grantOf(result, result.outcome === 'setup_required'), true);
    return { outcome: result.outcome };
  };

  private async begin(): Promise<void> {
    await this.askTabs();
    if (this.state.status !== 'starting') return;
    if (this.grant && this.isFresh(REFRESH_LEAD_MS)) return;
    try {
      await this.refreshGrant();
    } catch {
      this.retryLater();
    }
  }

  /** Asks the other tabs for their token, and waits a moment for it. */
  private askTabs(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(wait);
        this.onTaken = null;
        resolve();
      };
      const wait = setTimeout(done, this.askMs);
      this.onTaken = done;
      this.sync.post({ type: 'ask' });
    });
  }

  private refreshGrant(): Promise<SessionGrant | null> {
    this.inflight ??= this.runRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private runRefresh(): Promise<SessionGrant | null> {
    const seen = this.version;
    return this.sync.exclusive(async () => {
      // Another tab refreshed while this one waited: its token came by message.
      if (this.version !== seen && this.grant && this.isFresh(REFRESH_LEAD_MS))
        return this.grant;
      if (this.state.status === 'signed_out') return null;
      const epoch = this.epoch;
      const held = this.grant;
      let tokens: CookieSessionTokens;
      try {
        tokens = await this.port.refresh();
      } catch (thrown) {
        if (this.epoch !== epoch) return this.grant;
        if (!refreshRefused(thrown)) throw thrown;
        this.end(held ? 'ended' : 'no_session', held !== null);
        return null;
      }
      // A sign-in or sign-out came first: this answer is for what was before.
      if (this.epoch !== epoch) return this.grant;
      const keepSetup =
        held?.sessionId === tokens.sessionId && held.setupRequired;
      return this.take(grantOf(tokens, keepSetup), true);
    });
  }

  private take(grant: SessionGrant, post: boolean, takenAt = this.now()) {
    this.grant = grant;
    this.takenAt = takenAt;
    this.version += 1;
    this.failures = 0;
    this.set({
      status: 'signed_in',
      userId: grant.userId,
      sessionId: grant.sessionId,
      setupRequired: grant.setupRequired,
    });
    this.schedule();
    if (post) this.sync.post({ type: 'grant', grant });
    this.onTaken?.();
    return grant;
  }

  private end(reason: SignedOutReason, post: boolean): void {
    clearTimeout(this.timer);
    this.grant = null;
    this.epoch += 1;
    this.failures = 0;
    this.set({ status: 'signed_out', reason });
    if (post && reason !== 'no_session')
      this.sync.post({ type: 'ended', reason: reason as EndedReason });
    this.onTaken?.();
  }

  private hear(message: SyncMessage): void {
    switch (message.type) {
      case 'grant': {
        const held = this.grant;
        const older =
          held !== null &&
          held.sessionId === message.grant.sessionId &&
          held.setupRequired === message.grant.setupRequired &&
          Date.parse(message.grant.accessExpiresAt) <=
            Date.parse(held.accessExpiresAt);
        if (older) return;
        // Another tab signed in: a refresh on its way here is for before.
        if (held?.sessionId !== message.grant.sessionId) this.epoch += 1;
        this.take(message.grant, false);
        return;
      }
      case 'ended':
        this.end(message.reason, false);
        return;
      case 'ask':
        if (this.grant && this.isFresh(MIN_LEFT_MS))
          this.sync.post({ type: 'grant', grant: this.grant });
        return;
    }
  }

  /** Read through a call: a wait above may have changed it. */
  private signedOut(): boolean {
    return this.state.status === 'signed_out';
  }

  /** The time left on the token, by the device's clock. */
  private left(): number {
    if (!this.grant) return 0;
    const expires = Date.parse(this.grant.accessExpiresAt);
    return Number.isNaN(expires) ? 0 : expires - this.now();
  }

  private isFresh(minLeft: number): boolean {
    return (
      this.now() - this.takenAt < TRUST_NEW_TOKEN_MS || this.left() > minLeft
    );
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const left = this.left();
    const due = left > 2 * REFRESH_LEAD_MS ? left - REFRESH_LEAD_MS : left / 2;
    this.timer = setTimeout(
      () => this.refreshGrant().catch(() => this.retryLater()),
      Math.max(TRUST_NEW_TOKEN_MS, due),
    );
  }

  /** No answer came: try again, waiting longer each time. */
  private retryLater(): void {
    if (this.state.status === 'signed_out') return;
    const wait =
      RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)];
    this.failures += 1;
    if (this.state.status === 'starting')
      this.set({ status: 'starting', retrying: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.refreshGrant().catch(() => this.retryLater()),
      wait,
    );
  }

  /** Changes the state, keeping the same object when nothing changed. */
  private set(next: SessionState): void {
    const current: Readonly<Record<string, unknown>> = this.state;
    const incoming: Readonly<Record<string, unknown>> = next;
    const keys = new Set([...Object.keys(current), ...Object.keys(incoming)]);
    if ([...keys].every((key) => current[key] === incoming[key])) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
