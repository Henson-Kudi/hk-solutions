import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  CORE_STAFF_ROUTES,
  staffAcceptInviteRequest,
  staffFinishSignInRequest,
  staffInviteTokenRequest,
  staffRefreshRequest,
  staffSignInRequest,
  staffSignOutRequest,
  type StaffAcceptInviteRequest,
  type StaffFinishSignInRequest,
  type StaffInviteOpened,
  type StaffInviteTokenRequest,
  type StaffJoined,
  type StaffRefreshRequest,
  type StaffSessionTokens,
  type StaffSignInRequest,
  type StaffSignInStarted,
  type StaffSignOutRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { RequireScope } from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { CORE } from '../app/tokens';

/*
 * Why none of these takes an Idempotency-Key, as for a person's sign-in
 * (ADR 0079): storing an answer would store the tokens or the secret in
 * it, and each is safe to repeat as it is.
 */
const GIVES_TOKENS =
  'the answer holds tokens, which are never stored; a repeat starts another sign-in or is refused';
const ONE_USE = 'the token works once: a repeat is refused and changes nothing';
const READS_ONLY =
  'it changes nothing but the authenticator secret offered, which a repeat replaces; a POST only so that the token travels in the body';
const ENDS_ONCE = 'ending a session again is refused and changes nothing';

/**
 * Signing in and joining as HK's staff (@hk/contracts/core-api, ADR 0122):
 * the routes of someone with no staff session yet.
 *
 * Only the admin gateway reaches them, with a service token of its own and
 * the scope for these routes (ADR 0121): the token says the admin gateway
 * sent the request, not who is asking. Each use case checks the password,
 * the code or the token in the body that proves it.
 */
@Controller()
@RequireScope(ADMIN_GATEWAY_FORWARD_SCOPE)
export class StaffAuthController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** The first step: email and password. */
  @Post(CORE_STAFF_ROUTES.signIn)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  signIn(
    @Body(new ZodValidationPipe(staffSignInRequest)) input: StaffSignInRequest,
  ): Promise<StaffSignInStarted> {
    return this.core.staff.signIn(input);
  }

  /** The second step: a code from the authenticator, or a backup code. */
  @Post(CORE_STAFF_ROUTES.finishSignIn)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  async finishSignIn(
    @Body(new ZodValidationPipe(staffFinishSignInRequest))
    input: StaffFinishSignInRequest,
  ): Promise<StaffSessionTokens> {
    return tokensOf(await this.core.staff.completeSignIn(input));
  }

  @Post(CORE_STAFF_ROUTES.refresh)
  @HttpCode(200)
  @IdempotencyExempt(GIVES_TOKENS)
  async refresh(
    @Body(new ZodValidationPipe(staffRefreshRequest))
    input: StaffRefreshRequest,
  ): Promise<StaffSessionTokens> {
    return tokensOf(await this.core.staff.refresh(input));
  }

  @Post(CORE_STAFF_ROUTES.signOut)
  @HttpCode(204)
  @IdempotencyExempt(ENDS_ONCE)
  async signOut(
    @Body(new ZodValidationPipe(staffSignOutRequest))
    input: StaffSignOutRequest,
  ): Promise<void> {
    await this.core.staff.signOut(input);
  }

  /** What the invitation is for, and the authenticator secret to add. */
  @Post(CORE_STAFF_ROUTES.openInvite)
  @HttpCode(200)
  @IdempotencyExempt(READS_ONLY)
  async openInvite(
    @Body(new ZodValidationPipe(staffInviteTokenRequest))
    input: StaffInviteTokenRequest,
  ): Promise<StaffInviteOpened> {
    const opened = await this.core.staff.openInvite(input);
    return {
      email: opened.email,
      name: opened.name,
      roleName: opened.roleName,
      secret: opened.secret,
      uri: opened.uri,
      expiresAt: opened.expiresAt,
    };
  }

  /** Makes the account. The backup codes are in this answer only. */
  @Post(CORE_STAFF_ROUTES.acceptInvite)
  @HttpCode(201)
  @IdempotencyExempt(ONE_USE)
  async acceptInvite(
    @Body(new ZodValidationPipe(staffAcceptInviteRequest))
    input: StaffAcceptInviteRequest,
  ): Promise<StaffJoined> {
    const joined = await this.core.staff.acceptInvite(input);
    return { staffId: joined.staffId, backupCodes: [...joined.backupCodes] };
  }
}

/** Only the fields of the contract, whatever else the use case returns. */
const tokensOf = (tokens: StaffSessionTokens): StaffSessionTokens => ({
  sessionId: tokens.sessionId,
  accessToken: tokens.accessToken,
  accessExpiresAt: tokens.accessExpiresAt,
  refreshToken: tokens.refreshToken,
  refreshExpiresAt: tokens.refreshExpiresAt,
});
