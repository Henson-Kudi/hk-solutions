import {
  LEDGER_ERRORS,
  buildBalanceSheet,
  buildGeneralLedger,
  buildProfitAndLoss,
  buildTrialBalance,
  type BalanceSheet,
  type GeneralLedger,
  type ProfitAndLoss,
  type TrialBalance,
} from '@hk/core/ledger/domain';
import { DomainError, type Result } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
} from './ports';

/**
 * The reports every business has, read from its books.
 *
 * Each use case reads what the report needs inside one unit of work, so a
 * report shows the books at one moment, and hands it to the pure builder
 * in core/ledger/domain. Nothing is written.
 *
 * None of it runs offline: the books are kept on the server.
 */
export const REPORT_USE_CASES = {
  trialBalance: { name: 'core.ledger.trial_balance', offline: false },
  profitAndLoss: { name: 'core.ledger.profit_and_loss', offline: false },
  balanceSheet: { name: 'core.ledger.balance_sheet', offline: false },
  generalLedger: { name: 'core.ledger.general_ledger', offline: false },
  accountStatement: { name: 'core.ledger.account_statement', offline: false },
} as const;

/** The permission every report takes (@hk/contracts/permissions). The owner needs none. */
export const REPORT_PERMISSION = 'reports:view';

export interface LedgerReportsOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
}

interface ReportRequest {
  scope: BusinessScope;
  actor: Actor;
  /**
   * One branch's figures. Left out: the whole business's. Someone limited
   * to branches must name one of theirs.
   */
  branchId?: string | null;
}

export interface LedgerReportsService {
  /** Over whole periods: `from` is the first day of one, `to` the last day of one. */
  trialBalance(
    input: ReportRequest & { from: string; to: string },
  ): Promise<TrialBalance>;
  /** Over whole periods, as the trial balance. */
  profitAndLoss(
    input: ReportRequest & { from: string; to: string },
  ): Promise<ProfitAndLoss>;
  /** At the last day of a period. */
  balanceSheet(input: ReportRequest & { asOf: string }): Promise<BalanceSheet>;
  /** Between any two dates. With `accountId`, one account's. */
  generalLedger(
    input: ReportRequest & {
      from: string;
      to: string;
      accountId?: string | null;
    },
  ): Promise<GeneralLedger>;
  /** One account's lines between any two dates, with a running balance. */
  accountStatement(
    input: ReportRequest & { from: string; to: string; accountId: string },
  ): Promise<GeneralLedger>;
}

const denied = (): DomainError =>
  new DomainError(
    LEDGER_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    { kind: 'forbidden' },
  );

const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

export const createLedgerReports = (
  options: LedgerReportsOptions,
): LedgerReportsService => {
  const { ledger, chart, profiles, gate, unitOfWork } = options;

  /**
   * Runs `read` inside the business, for someone who may see its reports,
   * and gives it the branch the figures are for: null for the business.
   */
  const reading = <T>(
    input: ReportRequest,
    read: (branchId: string | null) => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (
        !input.actor.isOwner &&
        !input.actor.permissions.includes(REPORT_PERMISSION)
      ) {
        throw denied();
      }
      const branchId = input.branchId ?? null;
      const limitedTo = input.actor.branchIds ?? null;
      // Someone limited to branches sees one of theirs, never the whole
      // business and never another branch.
      if (
        limitedTo !== null &&
        (branchId === null || !limitedTo.includes(branchId))
      ) {
        throw denied();
      }
      return read(branchId);
    });

  /** What every statement is built from. */
  const basics = async (branchId: string | null) => ({
    chart: await chart.chart(),
    functionalCurrency: (await profiles.current()).functionalCurrency,
    periods: await ledger.listPeriods(),
    balances: await ledger.listBalances(),
    branchId,
  });

  const generalLedger: LedgerReportsService['generalLedger'] = (input) =>
    reading(input, async (branchId) => {
      const accountId = input.accountId ?? undefined;
      const filter = {
        ...(accountId === undefined ? {} : { accountId }),
        ...(branchId === null ? {} : { branchId }),
      };
      // Dates that are not dates are left for the builder to refuse.
      const asked = isDate(input.from) && isDate(input.to);
      return valueOf(
        buildGeneralLedger({
          chart: await chart.chart(),
          functionalCurrency: (await profiles.current()).functionalCurrency,
          branchId,
          from: input.from,
          to: input.to,
          accountId: input.accountId ?? null,
          lines: asked
            ? await ledger.listLines({
                ...filter,
                from: input.from,
                to: input.to,
              })
            : [],
          openings: asked
            ? await ledger.sumLinesBefore({ ...filter, before: input.from })
            : [],
        }),
      );
    });

  return {
    trialBalance: (input) =>
      reading(input, async (branchId) =>
        valueOf(
          buildTrialBalance({
            ...(await basics(branchId)),
            from: input.from,
            to: input.to,
          }),
        ),
      ),
    profitAndLoss: (input) =>
      reading(input, async (branchId) =>
        valueOf(
          buildProfitAndLoss({
            ...(await basics(branchId)),
            from: input.from,
            to: input.to,
          }),
        ),
      ),
    balanceSheet: (input) =>
      reading(input, async (branchId) =>
        valueOf(
          buildBalanceSheet({ ...(await basics(branchId)), asOf: input.asOf }),
        ),
      ),
    generalLedger,
    accountStatement: (input) => {
      if (typeof input.accountId !== 'string' || input.accountId === '') {
        return Promise.reject(
          new DomainError(
            LEDGER_ERRORS.REPORT_INVALID,
            'An account statement is for one account.',
            { kind: 'validation', details: { reason: 'account_missing' } },
          ),
        );
      }
      return generalLedger(input);
    },
  };
};
