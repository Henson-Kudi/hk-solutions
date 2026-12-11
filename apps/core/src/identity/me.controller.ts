import {
  CORE_ME_ROUTES,
  changePasswordRequest,
  inviteTokenRequest,
  passwordCodeRequest,
  type ChangePasswordRequest,
  type CodeSent,
  type InviteAccepted,
  type InviteTokenRequest,
  type MyBusinesses,
  type MySessions,
  type PasswordCodeRequest,
  type SessionsEnded,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePerson,
  type PersonPrincipal,
} from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';

/*
 * Why none of these takes an Idempotency-Key (ADR 0079).
 */
const ENDING_AGAIN =
  'ending a session that has ended changes nothing; a repeat ends at most a session started since, as asked';
const SENDS_A_CODE =
  'a repeat sends at most another code, and core limits how often one is sent';
const INVITE_USED_UP =
  'a repeat is refused: the invite is taken up, and its link no longer works';
const PROOF_USED_UP =
  'a repeat is refused: the current password or the code it gave no longer works';

const sessionIdParam = new ZodValidationPipe(z.uuid());

/**
 * A person's own account (@hk/contracts/core-api, ADR 0081, ADR 0082):
 * their sessions, their password and their businesses.
 *
 * Reached only with a person token (ADR 0079), which the gateway mints after
 * core has said whose session the request carries. The person and the
 * session are the token's: nothing in the body or the address can name
 * someone else.
 */
@Controller()
@RequirePerson()
export class MeController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /**
   * The businesses the person can enter now, by name (ADR 0082). One being
   * set up is listed for its owner only.
   */
  @Get(CORE_ME_ROUTES.businesses)
  async businesses(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<MyBusinesses> {
    const businesses = await this.core.onboarding.listMyBusinesses({
      userId: person.userId,
    });
    return { businesses };
  }

  @Get(CORE_ME_ROUTES.sessions)
  async sessions(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<MySessions> {
    const sessions = await this.core.sessions.listSessions({
      userId: person.userId,
      currentSessionId: person.sessionId,
    });
    return { sessions };
  }

  /** Ends one of the person's sessions. Another person's is left alone. */
  @Delete(CORE_ME_ROUTES.session)
  @HttpCode(204)
  @IdempotencyExempt(ENDING_AGAIN)
  async endSession(
    @CurrentPrincipal() person: PersonPrincipal,
    @Param('sessionId', sessionIdParam) sessionId: string,
  ): Promise<void> {
    await this.core.sessions.signOut({ userId: person.userId, sessionId });
  }

  @Post(CORE_ME_ROUTES.signOut)
  @HttpCode(204)
  @IdempotencyExempt(ENDING_AGAIN)
  async signOut(@CurrentPrincipal() person: PersonPrincipal): Promise<void> {
    await this.core.sessions.signOut({
      userId: person.userId,
      sessionId: person.sessionId,
    });
  }

  @Post(CORE_ME_ROUTES.signOutOthers)
  @HttpCode(200)
  @IdempotencyExempt(ENDING_AGAIN)
  signOutOthers(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<SessionsEnded> {
    return this.core.sessions.signOutEverywhere({
      userId: person.userId,
      exceptSessionId: person.sessionId,
    });
  }

  /** Every other session ends; this one stays. */
  @Put(CORE_ME_ROUTES.password)
  @HttpCode(204)
  @IdempotencyExempt(PROOF_USED_UP)
  async changePassword(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(changePasswordRequest))
    input: ChangePasswordRequest,
  ): Promise<void> {
    await this.core.accounts.changePassword({
      userId: person.userId,
      currentPassword: input.currentPassword ?? null,
      code: input.code ?? null,
      newPassword: input.newPassword,
      keepSessionId: person.sessionId,
    });
  }

  @Post(CORE_ME_ROUTES.passwordCode)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  passwordCode(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(passwordCodeRequest))
    input: PasswordCodeRequest,
  ): Promise<CodeSent> {
    return this.core.accounts.requestPasswordCode({
      userId: person.userId,
      channel: input.channel ?? null,
    });
  }

  /**
   * Takes up an invite (ADR 0084). The account must have verified the
   * phone number or email the invite was sent to. The business then shows
   * in /me/businesses.
   */
  @Post(CORE_ME_ROUTES.acceptInvite)
  @HttpCode(200)
  @IdempotencyExempt(INVITE_USED_UP)
  async acceptInvite(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(inviteTokenRequest)) input: InviteTokenRequest,
  ): Promise<InviteAccepted> {
    const membership = await this.core.invites.acceptInvite({
      token: input.token,
      userId: person.userId,
    });
    return {
      membershipId: membership.id,
      roleId: membership.roleId,
      branchIds: membership.branchIds ? [...membership.branchIds] : null,
      joinedAt: membership.joinedAt,
    };
  }
}
