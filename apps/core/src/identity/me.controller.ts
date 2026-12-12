import {
  CORE_ME_ROUTES,
  changeIdentifierRequest,
  changePasswordRequest,
  identifierCodeRequest,
  checkAuthenticatorRequest,
  inviteTokenRequest,
  addPasskeyRequest,
  renamePasskeyRequest,
  startStepUpRequest,
  verifyStepUpRequest,
  type AuthenticatorStatus,
  type ChangeIdentifierRequest,
  type ChangePasswordRequest,
  type CodeSent,
  type IdentifierChangeView,
  type IdentifierCodeRequest,
  type CheckAuthenticatorRequest,
  type InviteAccepted,
  type AddPasskeyRequest,
  type MyPasskeys,
  type PasskeyCeremony,
  type PasskeySummary,
  type RenamePasskeyRequest,
  type InviteTokenRequest,
  type MyBusinesses,
  type OpenRecovery,
  type MySessions,
  type PreparedAuthenticator,
  type PreparedBackupCodes,
  type SessionsEnded,
  type StartStepUpRequest,
  type StepUpGranted,
  type StepUpStarted,
  type VerifyStepUpRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  AllowSetupOnly,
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
const STARTS_A_CEREMONY =
  'a repeat makes another challenge, which expires unused in five minutes';
const SAME_AGAIN =
  'doing it again changes nothing: the same name, or a passkey already gone';
const INVITE_USED_UP =
  'a repeat is refused: the invite is taken up, and its link no longer works';
const STARTS_A_STEP_UP =
  'a repeat starts another step-up, which expires unused in five minutes; at most five stay open, and codes sent are limited';
const STEP_UP_USED_UP =
  'a right answer uses the step-up up: a repeat is refused and signs nothing';
const SHOWS_A_SECRET =
  'its answer is a secret shown once, which the idempotency store must never keep; a repeat makes new ones in place of those still waiting, and turns nothing on';
const CANCELLED_ALREADY =
  'cancelling again changes nothing: a repeat finds no recovery open, and says so';
const SENDS_A_CODE =
  'a repeat sends at most another code, and core limits how often one is sent';
const CODE_USED_UP =
  'a code from the app is taken once: a repeat is refused, and changes nothing more';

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
 *
 * A setup-only session (ADR 0094) reaches only the routes marked
 * @AllowSetupOnly: those that set up a passkey or the authenticator, and
 * signing out.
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
  @AllowSetupOnly()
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

  /**
   * Sets or changes the password, after a step-up (ADR 0088): the step-up
   * proves the person, so the body is only the new password. Every other
   * session ends; this one stays.
   */
  @Put(CORE_ME_ROUTES.password)
  @HttpCode(204)
  @RequireStepUp('core.password.change')
  @Idempotent({ transactions: 'own' })
  async changePassword(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(changePasswordRequest))
    input: ChangePasswordRequest,
  ): Promise<void> {
    await this.core.accounts.changePassword({
      userId: person.userId,
      newPassword: input.newPassword,
      keepSessionId: person.sessionId,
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
  @AllowSetupOnly()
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
  @AllowSetupOnly()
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
  @AllowSetupOnly()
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
  @AllowSetupOnly()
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
  @AllowSetupOnly()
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

  /** Whether the authenticator app is on, and backup codes left (ADR 0087). */
  @Get(CORE_ME_ROUTES.authenticator)
  @AllowSetupOnly()
  authenticator(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<AuthenticatorStatus> {
    return this.core.authenticators.status({ userId: person.userId });
  }

  /**
   * A new secret and ten backup codes to set the app up with, shown once.
   * Nothing is on until a code from the app is checked and it is turned on.
   */
  @Post(CORE_ME_ROUTES.authenticatorSetup)
  @AllowSetupOnly()
  @HttpCode(200)
  @IdempotencyExempt(SHOWS_A_SECRET)
  setUpAuthenticator(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<PreparedAuthenticator> {
    return this.core.authenticators.prepare({ userId: person.userId });
  }

  /** A code from the app, proving it holds the secret. */
  @Post(CORE_ME_ROUTES.authenticatorCheck)
  @AllowSetupOnly()
  @HttpCode(204)
  @IdempotencyExempt(CODE_USED_UP)
  async checkAuthenticator(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(checkAuthenticatorRequest))
    input: CheckAuthenticatorRequest,
  ): Promise<void> {
    await this.core.authenticators.check({
      userId: person.userId,
      code: input.code,
    });
  }

  /**
   * Turns the checked authenticator and its backup codes on, after a
   * step-up: a stolen session must not choose the second factor.
   */
  @Post(CORE_ME_ROUTES.authenticator)
  @AllowSetupOnly()
  @HttpCode(200)
  @RequireStepUp('core.authenticator.turn_on')
  @Idempotent({ transactions: 'own' })
  turnOnAuthenticator(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<AuthenticatorStatus> {
    return this.core.authenticators.turnOn({ userId: person.userId });
  }

  /** Removes the authenticator and every backup code, after a step-up. */
  @Delete(CORE_ME_ROUTES.authenticator)
  @HttpCode(204)
  @RequireStepUp('core.authenticator.remove')
  @Idempotent({ transactions: 'own' })
  async removeAuthenticator(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<void> {
    await this.core.authenticators.remove({ userId: person.userId });
  }

  /** New backup codes, shown once. The old ones work until replaced. */
  @Post(CORE_ME_ROUTES.newBackupCodes)
  @HttpCode(200)
  @IdempotencyExempt(SHOWS_A_SECRET)
  newBackupCodes(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<PreparedBackupCodes> {
    return this.core.authenticators.prepareBackupCodes({
      userId: person.userId,
    });
  }

  /** The new backup codes replace the old ones, after a step-up. */
  @Post(CORE_ME_ROUTES.backupCodes)
  @HttpCode(200)
  @RequireStepUp('core.backup_codes.replace')
  @Idempotent({ transactions: 'own' })
  replaceBackupCodes(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<AuthenticatorStatus> {
    return this.core.authenticators.replaceBackupCodes({
      userId: person.userId,
    });
  }

  /**
   * The recovery of the account under way, if any (ADR 0090): every
   * session of the person can see it, and cancel it below.
   */
  @Get(CORE_ME_ROUTES.recovery)
  async openRecovery(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<OpenRecovery> {
    return {
      recovery: await this.core.recovery.openRecovery({
        userId: person.userId,
      }),
    };
  }

  /**
   * Cancels the recovery under way. Any session of the person may: whoever
   * holds one is either the person, or already in and with no need of a
   * recovery. 404 IDENTITY_RECOVERY_NOT_FOUND when none is open.
   */
  @Delete(CORE_ME_ROUTES.recovery)
  @HttpCode(204)
  @IdempotencyExempt(CANCELLED_ALREADY)
  async cancelRecovery(
    @CurrentPrincipal() person: PersonPrincipal,
  ): Promise<void> {
    await this.core.recovery.cancelRecovery({ userId: person.userId });
  }

  /**
   * Sends a code to a phone number or email the person wants to add or
   * change to (ADR 0092): they prove they hold it before anything changes.
   */
  @Post(CORE_ME_ROUTES.identifierCode)
  @HttpCode(200)
  @IdempotencyExempt(SENDS_A_CODE)
  requestIdentifierCode(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(identifierCodeRequest))
    input: IdentifierCodeRequest,
  ): Promise<CodeSent> {
    return this.core.identifierChanges.requestIdentifierCode({
      userId: person.userId,
      identifier: input.identifier,
      channel: input.channel,
    });
  }

  /**
   * Adds or changes to it with its code, after a step-up (ADR 0087, ADR
   * 0092). The old one and the other one are told, with a link that
   * cancels for seven days.
   */
  @Put(CORE_ME_ROUTES.identifier)
  @HttpCode(200)
  @RequireStepUp('core.identifier.change')
  @Idempotent({ transactions: 'own' })
  changeIdentifier(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(changeIdentifierRequest))
    input: ChangeIdentifierRequest,
  ): Promise<IdentifierChangeView> {
    return this.core.identifierChanges.changeIdentifier({
      userId: person.userId,
      identifier: input.identifier,
      code: input.code,
    });
  }
}
