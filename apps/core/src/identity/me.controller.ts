import {
  CORE_ME_ROUTES,
  changePasswordRequest,
  inviteTokenRequest,
  addPasskeyRequest,
  renamePasskeyRequest,
  passwordCodeRequest,
  startStepUpRequest,
  verifyStepUpRequest,
  type ChangePasswordRequest,
  type CodeSent,
  type InviteAccepted,
  type AddPasskeyRequest,
  type MyPasskeys,
  type PasskeyCeremony,
  type PasskeySummary,
  type RenamePasskeyRequest,
  type InviteTokenRequest,
  type MyBusinesses,
  type MySessions,
  type PasswordCodeRequest,
  type SessionsEnded,
  type StartStepUpRequest,
  type StepUpGranted,
  type StepUpStarted,
  type VerifyStepUpRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePerson,
  RequireStepUp,
  type PersonPrincipal,
} from '@hk/platform/internal-auth';
import {
  Idempotent,
  IdempotencyExempt,
  ZodValidationPipe,
} from '@hk/platform/nest';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { passkeysOf } from './passkeys-of';

/*
 * Why none of these takes an Idempotency-Key (ADR 0079).
 */
const ENDING_AGAIN =
  'ending a session that has ended changes nothing; a repeat ends at most a session started since, as asked';
const SENDS_A_CODE =
  'a repeat sends at most another code, and core limits how often one is sent';
const STARTS_A_CEREMONY =
  'a repeat makes another challenge, which expires unused in five minutes';
const SAME_AGAIN =
  'doing it again changes nothing: the same name, or a passkey already gone';
const INVITE_USED_UP =
  'a repeat is refused: the invite is taken up, and its link no longer works';
const PROOF_USED_UP =
  'a repeat is refused: the current password or the code it gave no longer works';
const STARTS_A_STEP_UP =
  'a repeat starts another step-up, which expires unused in five minutes; at most five stay open, and codes sent are limited';
const STEP_UP_USED_UP =
  'a right answer uses the step-up up: a repeat is refused and signs nothing';

const sessionIdParam = new ZodValidationPipe(z.uuid());
const passkeyIdParam = new ZodValidationPipe(z.uuid());
const stepUpIdParam = new ZodValidationPipe(z.uuid());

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

  /**
   * Starts a step-up for a sensitive action (ADR 0086): what it will do,
   * in words to show, and how to prove it is you.
   */
  @Post(CORE_ME_ROUTES.stepUp)
  @HttpCode(201)
  @IdempotencyExempt(STARTS_A_STEP_UP)
  startStepUp(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(startStepUpRequest)) input: StartStepUpRequest,
  ): Promise<StepUpStarted> {
    return this.core.stepUp.start({
      userId: person.userId,
      sessionId: person.sessionId,
      action: input.action,
      businessId: input.businessId ?? null,
      idempotencyKey: input.idempotencyKey,
      request: {
        params: input.request.params,
        query: input.request.query,
        body: input.request.body ?? null,
      },
    }) as Promise<StepUpStarted>;
  }

  /** The proof: answered with a token for exactly the request started. */
  @Post(CORE_ME_ROUTES.verifyStepUp)
  @HttpCode(200)
  @IdempotencyExempt(STEP_UP_USED_UP)
  verifyStepUp(
    @CurrentPrincipal() person: PersonPrincipal,
    @Param('stepUpId', stepUpIdParam) stepUpId: string,
    @Body(new ZodValidationPipe(verifyStepUpRequest))
    input: VerifyStepUpRequest,
  ): Promise<StepUpGranted> {
    return this.core.stepUp.verify({
      userId: person.userId,
      sessionId: person.sessionId,
      stepUpId,
      proof: input,
    });
  }

  /** Starts adding a passkey (ADR 0085): the options for the device. */
  @Post(CORE_ME_ROUTES.passkeyRegistrationOptions)
  @HttpCode(200)
  @IdempotencyExempt(STARTS_A_CEREMONY)
  passkeyRegistrationOptions(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<PasskeyCeremony> {
    return passkeysOf(this.core).beginRegistration({
      userId: person.userId,
    }) as Promise<PasskeyCeremony>;
  }

  /**
   * Adds the passkey the device made, once its answer checks out. After a
   * step-up (ADR 0086): a stolen session must not leave a way back in.
   */
  @Post(CORE_ME_ROUTES.passkeys)
  @HttpCode(201)
  @RequireStepUp('core.passkeys.add')
  @Idempotent({ transactions: 'own' })
  addPasskey(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(addPasskeyRequest)) input: AddPasskeyRequest,
  ): Promise<PasskeySummary> {
    return passkeysOf(this.core).finishRegistration({
      userId: person.userId,
      challengeId: input.challengeId,
      response: input.response,
      name: input.name ?? null,
    });
  }

  @Get(CORE_ME_ROUTES.passkeys)
  async passkeys(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<MyPasskeys> {
    const passkeys = await passkeysOf(this.core).listPasskeys({
      userId: person.userId,
    });
    return { passkeys };
  }

  @Patch(CORE_ME_ROUTES.passkey)
  @HttpCode(204)
  @IdempotencyExempt(SAME_AGAIN)
  async renamePasskey(
    @CurrentPrincipal() person: PersonPrincipal,
    @Param('passkeyId', passkeyIdParam) passkeyId: string,
    @Body(new ZodValidationPipe(renamePasskeyRequest))
    input: RenamePasskeyRequest,
  ): Promise<void> {
    await passkeysOf(this.core).renamePasskey({
      userId: person.userId,
      passkeyId,
      name: input.name,
    });
  }

  /**
   * Removes a passkey, after a step-up (ADR 0086). Sessions it started go
   * on; the person can still sign in with a code, so they cannot lock
   * themselves out this way.
   */
  @Delete(CORE_ME_ROUTES.passkey)
  @HttpCode(204)
  @RequireStepUp('core.passkeys.remove')
  @Idempotent({ transactions: 'own' })
  async removePasskey(
    @CurrentPrincipal() person: PersonPrincipal,
    @Param('passkeyId', passkeyIdParam) passkeyId: string,
  ): Promise<void> {
    await passkeysOf(this.core).removePasskey({
      userId: person.userId,
      passkeyId,
    });
  }
}
