import {
  CORE_ACCOUNT_ROUTES,
  accountAdded,
  accountList,
  accountView,
  actingBranchQuery,
  addAccountRequest,
  assignRoleRequest,
  changeAccountRequest,
  chartImportPreview,
  listAccountsQuery,
  missingRolesQuery,
  missingRolesView,
  previewChartImportRequest,
  roleAssigned,
  type AccountAdded,
  type AccountList,
  type AccountView,
  type ActingBranchQuery,
  type AddAccountRequest,
  type AssignRoleRequest,
  type ChangeAccountRequest,
  type ChartImportPreview,
  type ListAccountsQuery,
  type MissingRolesQuery,
  type MissingRolesView,
  type PreviewChartImportRequest,
  type RoleAssigned,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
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
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

const idParam = new ZodValidationPipe(z.uuid());
const roleParam = new ZodValidationPipe(z.string().min(1).max(100));
const acting = new ZodValidationPipe(actingBranchQuery);

/**
 * The chart of accounts of a business (@hk/contracts/core-api, ADR 0104).
 *
 * The permission is checked here from the token, and again by the use case
 * from the membership as it stands, with the branches it is limited to.
 */
@Controller()
export class AccountsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_ACCOUNT_ROUTES.accounts)
  @RequirePermission('accounts:view')
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listAccountsQuery)) query: ListAccountsQuery,
  ): Promise<AccountList> {
    return accountList.parse({
      accounts: await this.core.chart.listAccounts({
        ...(await inBusiness(this.core, user)),
        branchId: query.branchId ?? null,
        includeArchived: query.includeArchived === 'true',
      }),
    });
  }

  @Post(CORE_ACCOUNT_ROUTES.accounts)
  @HttpCode(201)
  @RequirePermission('accounts:create')
  @Idempotent({ transactions: 'own' })
  async add(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(acting) query: ActingBranchQuery,
    @Body(new ZodValidationPipe(addAccountRequest)) body: AddAccountRequest,
  ): Promise<AccountAdded> {
    const { account, takeover } = await this.core.chart.addAccount({
      ...(await inBusiness(this.core, user)),
      actingBranchId: query.branchId ?? null,
      account: { ...body, parentId: body.parentId ?? null },
    });
    return accountAdded.parse({
      account,
      takeover: takeover && {
        fromAccountId: takeover.fromAccountId,
        role: takeover.role,
        balanceMoved: takeover.reclassBalance,
      },
    });
  }

  @Patch(CORE_ACCOUNT_ROUTES.account)
  @RequirePermission('accounts:update')
  @Idempotent({ transactions: 'own' })
  async change(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('accountId', idParam) accountId: string,
    @Query(acting) query: ActingBranchQuery,
    @Body(new ZodValidationPipe(changeAccountRequest))
    { version, ...changes }: ChangeAccountRequest,
  ): Promise<AccountView> {
    return accountView.parse(
      await this.core.chart.changeAccount({
        ...(await inBusiness(this.core, user)),
        actingBranchId: query.branchId ?? null,
        accountId,
        expectedVersion: version,
        changes,
      }),
    );
  }

  @Delete(CORE_ACCOUNT_ROUTES.account)
  @HttpCode(204)
  @RequirePermission('accounts:archive')
  @Idempotent({ transactions: 'own' })
  async remove(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('accountId', idParam) accountId: string,
    @Query(acting) query: ActingBranchQuery,
  ): Promise<void> {
    await this.core.chart.deleteAccount({
      ...(await inBusiness(this.core, user)),
      actingBranchId: query.branchId ?? null,
      accountId,
    });
  }

  @Post(CORE_ACCOUNT_ROUTES.archive)
  @HttpCode(200)
  @RequirePermission('accounts:archive')
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('accountId', idParam) accountId: string,
    @Query(acting) query: ActingBranchQuery,
  ): Promise<AccountView> {
    return accountView.parse(
      await this.core.chart.archiveAccount({
        ...(await inBusiness(this.core, user)),
        actingBranchId: query.branchId ?? null,
        accountId,
      }),
    );
  }

  @Post(CORE_ACCOUNT_ROUTES.restore)
  @HttpCode(200)
  @RequirePermission('accounts:archive')
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('accountId', idParam) accountId: string,
    @Query(acting) query: ActingBranchQuery,
  ): Promise<AccountView> {
    return accountView.parse(
      await this.core.chart.restoreAccount({
        ...(await inBusiness(this.core, user)),
        actingBranchId: query.branchId ?? null,
        accountId,
      }),
    );
  }

  /** The whole business's to choose: refused to someone limited to branches. */
  @Put(CORE_ACCOUNT_ROUTES.role)
  @RequirePermission('accounts:update')
  @Idempotent({ transactions: 'own' })
  async assignRole(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('role', roleParam) role: string,
    @Body(new ZodValidationPipe(assignRoleRequest)) body: AssignRoleRequest,
  ): Promise<RoleAssigned> {
    return roleAssigned.parse(
      await this.core.chart.assignRole({
        ...(await inBusiness(this.core, user)),
        role,
        accountId: body.accountId,
      }),
    );
  }

  @Get(CORE_ACCOUNT_ROUTES.missingRoles)
  @RequirePermission('accounts:view')
  async missingRoles(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(missingRolesQuery)) query: MissingRolesQuery,
  ): Promise<MissingRolesView> {
    return missingRolesView.parse({
      roles: await this.core.chart.missingRoles({
        ...(await inBusiness(this.core, user)),
        products: query.products,
      }),
    });
  }

  @Post(CORE_ACCOUNT_ROUTES.importPreview)
  @HttpCode(200)
  @RequirePermission('accounts:create')
  @IdempotencyExempt('It stores nothing: it only reads the file.')
  async previewImport(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(previewChartImportRequest))
    body: PreviewChartImportRequest,
  ): Promise<ChartImportPreview> {
    return chartImportPreview.parse(
      await this.core.chart.previewChartImport({
        ...(await inBusiness(this.core, user)),
        ...body,
      }),
    );
  }
}
