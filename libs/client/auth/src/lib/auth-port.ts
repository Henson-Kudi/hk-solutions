import type {
  CodeRequest,
  CodeSent,
  CookieCodeVerified,
  CookieSessionTokens,
  CookieSignInResult,
  FinishSignInRequest,
  PasskeyCeremony,
  ResetPasswordRequest,
  SignInWithCodeRequest,
  SignInWithPasskeyRequest,
  SignInWithPasswordRequest,
  SignUpRequest,
  SignedUp,
  VerifyCodeRequest,
} from '@hk/contracts/core-api';

/**
 * What the clients ask of core to sign a person up and in (ADR 0079,
 * ADR 0088), as the screens and the session see it (ADR 0132).
 *
 * The answers are a web client's (ADR 0131): no refresh token ever reaches
 * the caller. On the web the gateway keeps it in an httpOnly cookie. An
 * adapter for desktop or mobile keeps it in the system's key store itself
 * and answers the same way, so nothing above the port holds one.
 *
 * Each method rejects with an AuthProblem when core or the gateway refuses,
 * and with an AuthUnreachable when no answer came.
 */
export interface AuthPort {
  signUp(request: SignUpRequest): Promise<SignedUp>;
  /** The last code verified signs the person in (ADR 0133). */
  verifyCode(request: VerifyCodeRequest): Promise<CookieCodeVerified>;
  resendCode(request: CodeRequest): Promise<CodeSent>;

  signInWithPassword(
    request: SignInWithPasswordRequest,
  ): Promise<CookieSignInResult>;
  requestSignInCode(request: CodeRequest): Promise<CodeSent>;
  signInWithCode(request: SignInWithCodeRequest): Promise<CookieSignInResult>;
  /** Rejects with IDENTITY_PASSKEYS_OFF (404) where passkeys are off. */
  passkeySignInOptions(): Promise<PasskeyCeremony>;
  signInWithPasskey(
    request: SignInWithPasskeyRequest,
  ): Promise<CookieSignInResult>;
  /** The second step, for a person with an authenticator (ADR 0088). */
  finishSignIn(request: FinishSignInRequest): Promise<CookieSessionTokens>;

  /**
   * The next access token. The refresh token goes by the cookie, or from the
   * key store. Rejects with a 401 when the session is over.
   */
  refresh(): Promise<CookieSessionTokens>;
  /** Ends the session the access token belongs to. */
  signOut(accessToken: string): Promise<void>;

  requestPasswordReset(request: CodeRequest): Promise<CodeSent>;
  resetPassword(request: ResetPasswordRequest): Promise<void>;
}
