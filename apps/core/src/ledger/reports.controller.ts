import {
  CORE_REPORT_ROUTES,
  accountStatementQuery,
  balanceSheetQuery,
  balanceSheetView,
  generalLedgerQuery,
  generalLedgerView,
  periodReportQuery,
  profitAndLossView,
  trialBalanceView,
  type AccountStatementQuery,
  type BalanceSheetQuery,
  type BalanceSheetView,
  type GeneralLedgerQuery,
  type GeneralLedgerView,
  type PeriodReportQuery,
  type ProfitAndLossView,
  type TrialBalanceView,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { ZodValidationPipe } from '@hk/platform/nest';
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * What the books add up to (@hk/contracts/core-api, ADR 0106). Nothing here
 * writes.
 *
 * The permission is checked here from the token, and again by the use case
 * from the membership as it stands, with the branches it is limited to.
 */
@Controller()
export class ReportsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_REPORT_ROUTES.trialBalance)
  @RequirePermission('reports:view')
  async trialBalance(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(periodReportQuery)) query: PeriodReportQuery,
  ): Promise<TrialBalanceView> {
    return trialBalanceView.parse(
      await this.core.reports.trialBalance({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }

  @Get(CORE_REPORT_ROUTES.profitAndLoss)
  @RequirePermission('reports:view')
  async profitAndLoss(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(periodReportQuery)) query: PeriodReportQuery,
  ): Promise<ProfitAndLossView> {
    return profitAndLossView.parse(
      await this.core.reports.profitAndLoss({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }

  @Get(CORE_REPORT_ROUTES.balanceSheet)
  @RequirePermission('reports:view')
  async balanceSheet(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(balanceSheetQuery)) query: BalanceSheetQuery,
  ): Promise<BalanceSheetView> {
    return balanceSheetView.parse(
      await this.core.reports.balanceSheet({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }

  @Get(CORE_REPORT_ROUTES.generalLedger)
  @RequirePermission('reports:view')
  async generalLedger(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(generalLedgerQuery)) query: GeneralLedgerQuery,
  ): Promise<GeneralLedgerView> {
    return generalLedgerView.parse(
      await this.core.reports.generalLedger({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }

  @Get(CORE_REPORT_ROUTES.accountStatement)
  @RequirePermission('reports:view')
  async accountStatement(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(accountStatementQuery))
    query: AccountStatementQuery,
  ): Promise<GeneralLedgerView> {
    return generalLedgerView.parse(
      await this.core.reports.accountStatement({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }
}
