import {
  CORE_ROLE_ROUTES,
  createRoleRequest,
  updateRoleRequest,
  type BusinessRoles,
  type CreateRoleRequest,
  type RoleView,
  type UpdateRoleRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  grantedBy,
  roleRequiresStrongFactor,
  type Role,
} from '@hk/core/identity/domain';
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
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { actingOf } from './acting-of';

const roleIdParam = new ZodValidationPipe(z.uuid());

/** A role as it works, which for the owner is not what is stored. */
const viewOf = (role: Role): RoleView => ({
  id: role.id,
  key: role.key,
  name: role.name,
  permissions: grantedBy(role),
  requiresStrongFactor: roleRequiresStrongFactor(role),
});

/**
 * The roles of a business (@hk/contracts/core-api, ADR 0020, ADR 0096).
 *
 * The permission is checked here from the token, and again by the use case
 * from the member's role as it stands, with the rule that nobody acts on a
 * role that allows more than their own.
 */
@Controller()
export class RolesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_ROLE_ROUTES.roles)
  @RequirePermission('roles:view')
  async list(@CurrentPrincipal() user: UserPrincipal): Promise<BusinessRoles> {
    const roles = await this.core.access.listRoles(actingOf(user));
    return { roles: roles.map(viewOf) };
  }

  /** No step-up: a role does nothing until someone is given it. */
  @Post(CORE_ROLE_ROUTES.roles)
  @HttpCode(201)
  @RequirePermission('roles:manage')
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createRoleRequest)) input: CreateRoleRequest,
  ): Promise<RoleView> {
    return viewOf(
      await this.core.access.createRole({ ...actingOf(user), ...input }),
    );
  }

  /** After a step-up: everyone who holds the role is changed at once. */
  @Patch(CORE_ROLE_ROUTES.role)
  @HttpCode(200)
  @RequirePermission('roles:manage')
  @RequireStepUp('core.roles.update')
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
    @Param('roleId', roleIdParam) roleId: string,
    @Body(new ZodValidationPipe(updateRoleRequest)) input: UpdateRoleRequest,
  ): Promise<RoleView> {
    return viewOf(
      await this.core.access.updateRole({
        ...actingOf(user),
        ...input,
        roleId,
        stepUpId,
      }),
    );
  }

  /** No step-up: refused while anyone holds the role. */
  @Delete(CORE_ROLE_ROUTES.role)
  @HttpCode(204)
  @RequirePermission('roles:manage')
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('roleId', roleIdParam) roleId: string,
  ): Promise<void> {
    await this.core.access.deleteRole({ ...actingOf(user), roleId });
  }
}
