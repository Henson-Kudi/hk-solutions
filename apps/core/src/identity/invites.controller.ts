import {
  CORE_INVITE_ROUTES,
  inviteRequest,
  resendInviteRequest,
  type InviteRequest,
  type InviteResult,
  type ResendInviteRequest,
  type WaitingInvites,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { Acting } from '@hk/core/identity/application';
import { parseUserLocale } from '@hk/core/identity/domain';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';

const inviteIdParam = new ZodValidationPipe(z.uuid());

/** The member acting, in the business the gateway admitted them to. */
const actingOf = (user: UserPrincipal): Acting => ({
  scope: { tenantId: user.tenantId, businessId: user.businessId },
  actorUserId: user.userId,
});

/** "en" or "fr", or the sender's own language when left out. */
const localeOf = (text: string | null | undefined) =>
  text ? parseUserLocale(text) : undefined;

/**
 * Inviting people into a business (@hk/contracts/core-api, ADR 0084).
 *
 * Reached only with a user token (ADR 0079): the gateway has admitted the
 * member to the business, and the token names both. The permission is
 * checked here from the token, and again by the use case from the
 * member's role as it stands.
 *
 * Each write sends a message, so it takes an Idempotency-Key: a retry gets
 * the first answer and sends nothing. Each use case opens its own
 * transactions, and sends between them.
 */
@Controller()
export class InvitesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Post(CORE_INVITE_ROUTES.invites)
  @HttpCode(201)
  @RequirePermission('members:invite')
  @Idempotent({ transactions: 'own' })
  invite(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(inviteRequest)) input: InviteRequest,
  ): Promise<InviteResult> {
    return this.core.invites.inviteMember({
      ...actingOf(user),
      identifier: input.identifier,
      roleId: input.roleId,
      branchIds: input.branchIds ?? null,
      locale: localeOf(input.locale),
    }) as Promise<InviteResult>;
  }

  @Get(CORE_INVITE_ROUTES.invites)
  @RequirePermission('members:view')
  async list(@CurrentPrincipal() user: UserPrincipal): Promise<WaitingInvites> {
    const invites = await this.core.invites.listInvites(actingOf(user));
    return { invites } as WaitingInvites;
  }

  @Post(CORE_INVITE_ROUTES.resend)
  @HttpCode(200)
  @RequirePermission('members:invite')
  @Idempotent({ transactions: 'own' })
  resend(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('inviteId', inviteIdParam) inviteId: string,
    @Body(new ZodValidationPipe(resendInviteRequest))
    input: ResendInviteRequest,
  ): Promise<InviteResult> {
    return this.core.invites.resendInvite({
      ...actingOf(user),
      inviteId,
      locale: localeOf(input.locale),
    }) as Promise<InviteResult>;
  }

  @Delete(CORE_INVITE_ROUTES.invite)
  @HttpCode(204)
  @RequirePermission('members:invite')
  @Idempotent({ transactions: 'own' })
  async cancel(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('inviteId', inviteIdParam) inviteId: string,
  ): Promise<void> {
    await this.core.invites.cancelInvite({ ...actingOf(user), inviteId });
  }
}
