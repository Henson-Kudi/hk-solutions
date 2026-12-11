import {
  CORE_AUTH_ROUTES,
  GATEWAY_FORWARD_SCOPE,
  cancelIdentifierChangeRequest,
  cancelRecoveryRequest,
  codeRequest,
  finishSignInRequest,
  inviteTokenRequest,
  signInWithPasskeyRequest,
  recoveryCodeRequest,
  refreshRequest,
  resetPasswordRequest,
  signInWithCodeRequest,
  signInWithPasswordRequest,
  signUpRequest,
  verifyCodeRequest,
  type CancelIdentifierChangeRequest,
  type CancelRecoveryRequest,
  type CodeRequest,
  type CodeSent,
  type CodeVerified,
  type FinishSignInRequest,
  type InvitePreview,
  type InviteTokenRequest,
  type PasskeyCeremony,
  type RecoveryCodeRequest,
  type RecoveryCompleted,
  type RecoveryView,
  type SignInWithPasskeyRequest,
  type RefreshRequest,
  type ResetPasswordRequest,
  type SessionTokens,
  type SignInResult,
  type SignInWithCodeRequest,
  type SignInWithPasswordRequest,
  type SignUpRequest,
  type SignedUp,
  type VerifyCodeRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { signedIn } from '@hk/core/identity/application';
import { RequireScope } from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { CORE } from '../app/tokens';
import { passkeysOf } from './passkeys-of';

/*
 * Why none of these takes an Idempotency-Key (ADR 0079). Storing an answer
 * would store the tokens in it, and each is safe to repeat as it is.
 */
const ONE_USE_CODE =
  'the code works once: a repeat is refused and changes nothing';
const SENDS_A_CODE =
  'a repeat sends at most another code, and core limits how often one is sent';
const STARTS_A_CEREMONY =
  'a repeat makes another challenge, which expires unused in five minutes';
const READS_ONLY =
  'it changes nothing: a POST only so that the token travels in the body, not the address';
const CANCELS_ONCE =
  'cancelling again changes nothing: a repeat answers the same, and tells nobody twice';
const GIVES_TOKENS =
  'the answer holds tokens, which are never stored; a repeat starts another session or is refused';

/**
 * Signing up and signing in (@hk/contracts/core-api, ADR 0080): the routes
 * of a person with no session yet.
 *
 * Only the gateway reaches them, forwarding a client's request with a
 * service token of its own (ADR 0079): the token says the gateway sent it,
 * not who the person is. The person is who the body says, and each use case
 * checks the code or password that proves it.
 */
@Controller()
@RequireScope(GATEWAY_FORWARD_SCOPE)
export class AuthController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Makes an account and sends a code to its phone number, or its email. */
  @Post(CORE_AUTH_ROUTES.signUp)
  @HttpCode(201)
  @IdempotencyExempt(
    'a repeat replaces a sign-up nobody verified, or is refused for one that was; it sends at most another code',
  )
  signUp(
    @Body(new ZodValidationPipe(signUpRequest)) input: SignUpRequest,
  ): Promise<SignedUp> {
    return this.core.accounts.signUp(input);
  }

  /** Proves the person holds the phone number or email. */
  @Post(CORE_AUTH_ROUTES.verifyCode)
  @HttpCode(200)
  @IdempotencyExempt(ONE_USE_CODE)
  verifyCode(
    @Body(new ZodValidationPipe(verifyCodeRequest)) input: VerifyCodeRequest,
  ): Promise<CodeVerified> {
    return this.core.accounts.verifyCode(input);
  }

  /** Sends the sign-up code again. */
  @Post(CORE_AUTH_ROUTES.resendCode)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  resendCode(
    @Body(new ZodValidationPipe(codeRequest)) input: CodeRequest,
  ): Promise<CodeSent> {
    return this.core.accounts.resendCode(input);
  }

  /**
   * Signs in with a password. A person with an authenticator gets the
   * second step to take, not a session (ADR 0088).
   */
  @Post(CORE_AUTH_ROUTES.signInWithPassword)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  signInWithPassword(
    @Body(new ZodValidationPipe(signInWithPasswordRequest))
    input: SignInWithPasswordRequest,
  ): Promise<SignInResult> {
    return this.core.sessions.signInWithPassword(input);
  }

  /** Sends a code to sign in with. */
  @Post(CORE_AUTH_ROUTES.requestSignInCode)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  requestSignInCode(
    @Body(new ZodValidationPipe(codeRequest)) input: CodeRequest,
  ): Promise<CodeSent> {
    return this.core.sessions.requestSignInCode(input);
  }

  /** Signs in with a code. The same second step may follow. */
  @Post(CORE_AUTH_ROUTES.signInWithCode)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  signInWithCode(
    @Body(new ZodValidationPipe(signInWithCodeRequest))
    input: SignInWithCodeRequest,
  ): Promise<SignInResult> {
    return this.core.sessions.signInWithCode(input);
  }

  /**
   * A sign-in's second step: a code from the authenticator app or a backup
   * code, with the token the first step gave. Starts the session.
   */
  @Post(CORE_AUTH_ROUTES.finishSignIn)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  finishSignIn(
    @Body(new ZodValidationPipe(finishSignInRequest))
    input: FinishSignInRequest,
  ): Promise<SessionTokens> {
    return this.core.sessions.finishSignIn(input);
  }

  /**
   * A new pair of tokens for the refresh token. A refresh token used twice
   * ends the session, as it would if it had been stolen.
   */
  @Post(CORE_AUTH_ROUTES.refresh)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  refresh(
    @Body(new ZodValidationPipe(refreshRequest)) input: RefreshRequest,
  ): Promise<SessionTokens> {
    return this.core.sessions.refresh(input);
  }

  /** Sends a code to reset the password with. */
  @Post(CORE_AUTH_ROUTES.requestPasswordReset)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  requestPasswordReset(
    @Body(new ZodValidationPipe(codeRequest)) input: CodeRequest,
  ): Promise<CodeSent> {
    return this.core.accounts.requestPasswordReset(input);
  }

  /** Sets a new password, given the code. Every session of the person ends. */
  @Post(CORE_AUTH_ROUTES.resetPassword)
  @HttpCode(204)
  @IdempotencyExempt(ONE_USE_CODE)
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordRequest))
    input: ResetPasswordRequest,
  ): Promise<void> {
    await this.core.accounts.resetPassword(input);
  }

  /**
   * What an invite link offers, before signing in (ADR 0084): the
   * business, the role, and which phone number or email (masked) to sign
   * in with. The token is the only proof.
   */
  @Post(CORE_AUTH_ROUTES.previewInvite)
  @HttpCode(200)
  @IdempotencyExempt(READS_ONLY)
  previewInvite(
    @Body(new ZodValidationPipe(inviteTokenRequest)) input: InviteTokenRequest,
  ): Promise<InvitePreview> {
    return this.core.invites.previewInvite(input);
  }

  /**
   * Starts a passkey sign-in (ADR 0085). It names no account, so its answer
   * is the same for everyone.
   */
  @Post(CORE_AUTH_ROUTES.passkeySignInOptions)
  @HttpCode(200)
  @IdempotencyExempt(STARTS_A_CEREMONY)
  passkeySignInOptions(): Promise<PasskeyCeremony> {
    return passkeysOf(this.core).beginSignIn() as Promise<PasskeyCeremony>;
  }

  /**
   * Signs in with the device's answer, and starts a session. A passkey is
   * two factors already, so it never needs a second step; the answer has
   * the same shape as the other sign-ins' (ADR 0088).
   */
  @Post(CORE_AUTH_ROUTES.signInWithPasskey)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  async signInWithPasskey(
    @Body(new ZodValidationPipe(signInWithPasskeyRequest))
    input: SignInWithPasskeyRequest,
  ): Promise<SignInResult> {
    return signedIn(
      await passkeysOf(this.core).finishSignIn({
        challengeId: input.challengeId,
        response: input.response,
        deviceName: input.deviceName ?? null,
      }),
    );
  }

  /**
   * Sends a code to start, or later complete, a recovery (ADR 0087, ADR
   * 0090). To a phone number or email that is not verified on an account,
   * it answers the same and sends nothing.
   */
  @Post(CORE_AUTH_ROUTES.requestRecoveryCode)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  requestRecoveryCode(
    @Body(new ZodValidationPipe(codeRequest)) input: CodeRequest,
  ): Promise<CodeSent> {
    return this.core.recovery.requestRecoveryCode(input);
  }

  /**
   * Starts a recovery with the code. The wait begins, and every phone
   * number and email of the person is told, with a link to cancel.
   */
  @Post(CORE_AUTH_ROUTES.startRecovery)
  @HttpCode(201)
  @IdempotencyExempt(ONE_USE_CODE)
  startRecovery(
    @Body(new ZodValidationPipe(recoveryCodeRequest))
    input: RecoveryCodeRequest,
  ): Promise<RecoveryView> {
    return this.core.recovery.startRecovery(input);
  }

  /**
   * Completes a recovery after the wait, with a fresh code to the phone
   * number or email it was started with. Removes the authenticator, the
   * backup codes and every passkey, and ends every session.
   */
  @Post(CORE_AUTH_ROUTES.completeRecovery)
  @HttpCode(200)
  @IdempotencyExempt(ONE_USE_CODE)
  async completeRecovery(
    @Body(new ZodValidationPipe(recoveryCodeRequest))
    input: RecoveryCodeRequest,
  ): Promise<RecoveryCompleted> {
    const { removedPasskeys } =
      await this.core.recovery.completeRecovery(input);
    return { removedPasskeys };
  }

  /**
   * Cancels a recovery with the token from a notice's link. The token is
   * the only proof: whoever holds the message may cancel, which is safe.
   */
  @Post(CORE_AUTH_ROUTES.cancelRecovery)
  @HttpCode(204)
  @IdempotencyExempt(CANCELS_ONCE)
  async cancelRecovery(
    @Body(new ZodValidationPipe(cancelRecoveryRequest))
    input: CancelRecoveryRequest,
  ): Promise<void> {
    await this.core.recovery.cancelRecoveryByLink(input);
  }

  /**
   * Cancels a change of phone number or email with the token from the
   * notice's link (ADR 0092): the old one comes back and every session
   * ends. The token is the only proof: it went only to the old one and
   * the other one.
   */
  @Post(CORE_AUTH_ROUTES.cancelIdentifierChange)
  @HttpCode(204)
  @IdempotencyExempt(CANCELS_ONCE)
  async cancelIdentifierChange(
    @Body(new ZodValidationPipe(cancelIdentifierChangeRequest))
    input: CancelIdentifierChangeRequest,
  ): Promise<void> {
    await this.core.identifierChanges.cancelIdentifierChangeByLink(input);
  }
}
