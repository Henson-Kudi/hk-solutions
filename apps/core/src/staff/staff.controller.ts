import {
  CORE_STAFF_ROUTES,
  staffChangeRequest,
  staffCreateRoleRequest,
  staffInviteRequest,
  staffUpdateRoleRequest,
  type StaffChangeRequest,
  type StaffCreateRoleRequest,
  type StaffInviteRequest,
  type StaffInviteSent,
  type StaffInvites,
  type StaffMemberView,
  type StaffMembers,
  type StaffRoleView,
  type StaffRoles,
  type StaffUpdateRoleRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  STAFF_PERMISSIONS,
  type StaffActor,
  type StaffInviteView,
  type StaffView,
} from '@hk/core/staff/application';
import { permissionsOfRole, type StaffRole } from '@hk/core/staff/domain';
import {
  CurrentPrincipal,
  RequireStaff,
  type StaffPrincipal,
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
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';

const VIEW = STAFF_PERMISSIONS.view;
const MANAGE = STAFF_PERMISSIONS.manage;

const idParam = new ZodValidationPipe(z.uuid());

/*
 * Why none of these takes an Idempotency-Key (ADR 0122). Each is safe to
 * repeat as it is: a repeat is refused with a code that says it was done,
 * or does the same again.
 */
const REFUSED_AGAIN = {
  invite:
    'a repeat is refused (STAFF_EMAIL_TAKEN) before any email goes, while the invitation is open',
  revoke: 'a repeat is refused (STAFF_INVITE_NOT_FOUND) and changes nothing',
  change:
    'a repeat is refused (STAFF_CHANGE_REFUSED, no_change) and changes nothing',
  createRole: 'a repeat is refused (STAFF_ROLE_NAME_TAKEN) and changes nothing',
  updateRole:
    'it sets the name and the permissions to what is sent: a repeat leaves them so',
  deleteRole: 'a repeat is refused (STAFF_ROLE_NOT_FOUND) and changes nothing',
} as const;

const actorOf = (staff: StaffPrincipal): StaffActor => ({
  staffId: staff.staffId,
  permissions: staff.permissions,
});

const memberViewOf = (member: StaffView): StaffMemberView => ({
  id: member.id,
  email: member.email,
  name: member.name,
  roleId: member.roleId,
  status: member.status,
  createdAt: member.createdAt,
});

const inviteViewOf = (invite: StaffInviteView) => ({
  id: invite.id,
  email: invite.email,
  name: invite.name,
  roleId: invite.roleId,
  expiresAt: invite.expiresAt,
  createdAt: invite.createdAt,
});

/** A role as it works: for the administrator's, every permission there is. */
const roleViewOf = (role: StaffRole): StaffRoleView => ({
  id: role.id,
  key: role.key,
  name: role.name,
  permissions: [...permissionsOfRole(role)],
  createdAt: role.createdAt,
});

/**
 * HK's staff, their invitations and their roles (@hk/contracts/core-api,
 * ADR 0120, ADR 0122). Only a staff token reaches these routes, minted by
 * the admin gateway for a session core has just checked (ADR 0121).
 *
 * The permission is checked here from the token, and again by the use case
 * from the staff member's role as it stands, with the rule that nobody
 * gives more than they hold.
 */
@Controller()
export class StaffController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_STAFF_ROUTES.members)
  @RequireStaff(VIEW)
  async members(
    @CurrentPrincipal() staff: StaffPrincipal,
  ): Promise<StaffMembers> {
    const found = await this.core.staff.listStaff({ actor: actorOf(staff) });
    return { staff: found.map(memberViewOf) };
  }

  /** Another role, suspend, reinstate or remove. */
  @Post(CORE_STAFF_ROUTES.memberChanges)
  @HttpCode(200)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.change)
  async change(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('staffId', idParam) staffId: string,
    @Body(new ZodValidationPipe(staffChangeRequest)) input: StaffChangeRequest,
  ): Promise<StaffMemberView> {
    return memberViewOf(
      await this.core.staff.changeStaff({
        actor: actorOf(staff),
        staffId,
        change: input.change,
        ...(input.change === 'role' ? { roleId: input.roleId } : {}),
      }),
    );
  }

  @Get(CORE_STAFF_ROUTES.invites)
  @RequireStaff(VIEW)
  async invites(
    @CurrentPrincipal() staff: StaffPrincipal,
  ): Promise<StaffInvites> {
    const found = await this.core.staff.listInvites({ actor: actorOf(staff) });
    return { invites: found.map(inviteViewOf) };
  }

  /** The link goes by email to the person invited, never in this answer. */
  @Post(CORE_STAFF_ROUTES.invites)
  @HttpCode(201)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.invite)
  async invite(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Body(new ZodValidationPipe(staffInviteRequest)) input: StaffInviteRequest,
  ): Promise<StaffInviteSent> {
    const sent = await this.core.staff.invite({
      actor: actorOf(staff),
      email: input.email,
      name: input.name,
      roleId: input.roleId,
      ...(input.locale ? { locale: input.locale } : {}),
    });
    return {
      inviteId: sent.inviteId,
      expiresAt: sent.expiresAt,
      delivery: sent.delivery,
    };
  }

  @Delete(CORE_STAFF_ROUTES.invite)
  @HttpCode(204)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.revoke)
  async revokeInvite(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('inviteId', idParam) inviteId: string,
  ): Promise<void> {
    await this.core.staff.revokeInvite({ actor: actorOf(staff), inviteId });
  }

  @Get(CORE_STAFF_ROUTES.roles)
  @RequireStaff(VIEW)
  async roles(@CurrentPrincipal() staff: StaffPrincipal): Promise<StaffRoles> {
    const found = await this.core.staff.listRoles({ actor: actorOf(staff) });
    return { roles: found.map(roleViewOf) };
  }

  @Post(CORE_STAFF_ROUTES.roles)
  @HttpCode(201)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.createRole)
  async createRole(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Body(new ZodValidationPipe(staffCreateRoleRequest))
    input: StaffCreateRoleRequest,
  ): Promise<StaffRoleView> {
    return roleViewOf(
      await this.core.staff.createRole({
        actor: actorOf(staff),
        name: input.name,
        permissions: input.permissions,
      }),
    );
  }

  @Patch(CORE_STAFF_ROUTES.role)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.updateRole)
  async updateRole(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('roleId', idParam) roleId: string,
    @Body(new ZodValidationPipe(staffUpdateRoleRequest))
    input: StaffUpdateRoleRequest,
  ): Promise<StaffRoleView> {
    return roleViewOf(
      await this.core.staff.updateRole({
        actor: actorOf(staff),
        roleId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.permissions !== undefined
          ? { permissions: input.permissions }
          : {}),
      }),
    );
  }

  @Delete(CORE_STAFF_ROUTES.role)
  @HttpCode(204)
  @RequireStaff(MANAGE)
  @IdempotencyExempt(REFUSED_AGAIN.deleteRole)
  async deleteRole(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('roleId', idParam) roleId: string,
  ): Promise<void> {
    await this.core.staff.deleteRole({ actor: actorOf(staff), roleId });
  }
}
