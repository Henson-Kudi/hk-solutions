import {
  CORE_MEMBER_ROUTES,
  changeMemberRoleRequest,
  memberState,
  setMemberBranchesRequest,
  type BusinessMembers,
  type ChangeMemberRoleRequest,
  type MemberState,
  type SetMemberBranchesRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { Membership } from '@hk/core/identity/domain';
import {
  CurrentPrincipal,
  CurrentStepUp,
  RequirePermission,
  RequireStepUp,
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
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { actingOf } from './acting-of';

const memberIdParam = new ZodValidationPipe(z.uuid());

const stateOf = (membership: Membership): MemberState =>
  memberState.parse(membership);

/**
 * The members of a business (@hk/contracts/core-api, ADR 0020, ADR 0097).
 *
 * The permission is checked here from the token, and again by the use case
 * from the member's role as it stands, with the rules that nobody gives or
 * acts on access greater than their own, changes their own membership, or
 * touches the owner's.
 *
 * A new role, a suspension and a removal sign the person out everywhere,
 * after the change has committed (ADR 0094).
 */
@Controller()
export class MembersController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_MEMBER_ROUTES.members)
  @RequirePermission('members:view')
  async list(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<BusinessMembers> {
    const members = await this.core.access.listMembers(actingOf(user));
    return { members } as BusinessMembers;
  }

  @Put(CORE_MEMBER_ROUTES.role)
  @HttpCode(200)
  @RequirePermission('members:update')
  @RequireStepUp('core.members.change_role')
  @Idempotent({ transactions: 'own' })
  async changeRole(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
    @Param('memberId', memberIdParam) membershipId: string,
    @Body(new ZodValidationPipe(changeMemberRoleRequest))
    input: ChangeMemberRoleRequest,
  ): Promise<MemberState> {
    return stateOf(
      await this.core.access.changeMemberRole({
        ...actingOf(user),
        membershipId,
        roleId: input.roleId,
        stepUpId,
      }),
    );
  }

  @Put(CORE_MEMBER_ROUTES.branches)
  @HttpCode(200)
  @RequirePermission('members:update')
  @Idempotent({ transactions: 'own' })
  async setBranches(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('memberId', memberIdParam) membershipId: string,
    @Body(new ZodValidationPipe(setMemberBranchesRequest))
    input: SetMemberBranchesRequest,
  ): Promise<MemberState> {
    return stateOf(
      await this.core.access.setMemberBranches({
        ...actingOf(user),
        membershipId,
        branchIds: input.branchIds,
      }),
    );
  }

  /** No step-up: keeping someone out must be quick, and can be undone. */
  @Post(CORE_MEMBER_ROUTES.suspend)
  @HttpCode(200)
  @RequirePermission('members:update')
  @Idempotent({ transactions: 'own' })
  async suspend(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('memberId', memberIdParam) membershipId: string,
  ): Promise<MemberState> {
    return stateOf(
      await this.core.access.suspendMember({ ...actingOf(user), membershipId }),
    );
  }

  @Post(CORE_MEMBER_ROUTES.reinstate)
  @HttpCode(200)
  @RequirePermission('members:update')
  @Idempotent({ transactions: 'own' })
  async reinstate(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('memberId', memberIdParam) membershipId: string,
  ): Promise<MemberState> {
    return stateOf(
      await this.core.access.reinstateMember({
        ...actingOf(user),
        membershipId,
      }),
    );
  }

  @Delete(CORE_MEMBER_ROUTES.member)
  @HttpCode(204)
  @RequirePermission('members:remove')
  @RequireStepUp('core.members.remove')
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
    @Param('memberId', memberIdParam) membershipId: string,
  ): Promise<void> {
    await this.core.access.removeMember({
      ...actingOf(user),
      membershipId,
      stepUpId,
    });
  }
}
