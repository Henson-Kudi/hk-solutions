import type {
  Account,
  AccountChanges,
  NewAccountInput,
  Takeover,
} from '@hk/core/accounts/domain';
import type { SystemRole } from '@hk/country-packs/kernel';
import { notImplemented } from './not-implemented';
import type {
  AccountLedger,
  AccountRepository,
  AccountsAudit,
  AccountsUnitOfWork,
  Actor,
  BusinessGate,
  BusinessScope,
  ChartProfiles,
} from './ports';

/**
 * The chart of accounts of a business: making it, and every change to it.
 *
 * The rules are core/accounts/domain's. A use case reads the chart, asks
 * the ledger for the facts the rules need, has the change planned, and
 * saves the plan. All of it happens in one unit of work, under a lock on
 * the business's chart, so the chart that was checked is the chart that is
 * changed.
 *
 * Listing runs offline: a till choosing an account for a cash movement has
 * the chart from its last sync. Changing the chart needs the server, where
 * the ledger is.
 */
export const CHART_USE_CASES = {
  listAccounts: { name: 'core.accounts.list_accounts', offline: true },
  createChartFromTemplate: {
    name: 'core.accounts.create_chart_from_template',
    offline: false,
  },
  previewChartImport: {
    name: 'core.accounts.preview_chart_import',
    offline: false,
  },
  importChart: { name: 'core.accounts.import_chart', offline: false },
  addAccount: { name: 'core.accounts.add_account', offline: false },
  changeAccount: { name: 'core.accounts.change_account', offline: false },
  assignRole: { name: 'core.accounts.assign_role', offline: false },
  archiveAccount: { name: 'core.accounts.archive_account', offline: false },
  restoreAccount: { name: 'core.accounts.restore_account', offline: false },
  deleteAccount: { name: 'core.accounts.delete_account', offline: false },
} as const;

/** The permissions of the chart (@hk/contracts/permissions). The owner needs none. */
export const CHART_PERMISSIONS = {
  view: 'accounts:view',
  create: 'accounts:create',
  update: 'accounts:update',
  archive: 'accounts:archive',
} as const;

export interface ChartOfAccountsOptions {
  accounts: AccountRepository;
  ledger: AccountLedger;
  profiles: ChartProfiles;
  gate: BusinessGate;
  unitOfWork: AccountsUnitOfWork;
  /** Makes account ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Optional: where changes are recorded. */
  audit?: AccountsAudit;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/**
 * `actingBranchId` says the person acts for one branch. Someone whose
 * membership limits them to branches must name one of theirs.
 */
interface InBranch extends InBusiness {
  actingBranchId?: string | null;
}

interface OnAccount extends InBranch {
  accountId: string;
  /** The version the person read. When given and stale, nothing changes. */
  expectedVersion?: number;
}

export interface ChartImportPreview {
  /** How many accounts the file holds. */
  accounts: number;
  /** The roles the business's products need that no account holds yet. */
  unmappedRoles: SystemRole[];
  /** For those roles, the accounts the country's template suggests, by code. */
  suggestedMapping: Record<string, string>;
}

export interface ChartOfAccountsService {
  /**
   * The chart, by code. With `branchId`, only what that branch sees; a
   * person limited to branches must name one of theirs.
   */
  listAccounts(
    input: InBusiness & {
      branchId?: string | null;
      includeArchived?: boolean;
    },
  ): Promise<Account[]>;
  /** Gives a business with no chart its country's. */
  createChartFromTemplate(input: InBusiness): Promise<Account[]>;
  /** Reads a CSV file and says what is still to map. Stores nothing. */
  previewChartImport(
    input: InBusiness & { csv: unknown; roleMapping?: unknown },
  ): Promise<ChartImportPreview>;
  /** Gives a business with no chart the one in a CSV file, whole or not at all. */
  importChart(
    input: InBusiness & { csv: unknown; roleMapping?: unknown },
  ): Promise<Account[]>;
  /**
   * Adds an account. When it is the first sub-account of an account in
   * use, it takes over that account's role, and the ledger moves the
   * balance to it, in the same unit of work.
   */
  addAccount(
    input: InBranch & { account: Omit<NewAccountInput, 'id'> },
  ): Promise<{ account: Account; takeover: Takeover | null }>;
  changeAccount(
    input: OnAccount & { changes: AccountChanges },
  ): Promise<Account>;
  /** Puts a role on an account, or with `accountId` null takes it off. */
  assignRole(
    input: InBusiness & { role: unknown; accountId: string | null },
  ): Promise<{ previous: Account | null; holder: Account | null }>;
  archiveAccount(input: OnAccount): Promise<Account>;
  restoreAccount(input: OnAccount): Promise<Account>;
  /** Removes an account that was never used. */
  deleteAccount(input: OnAccount): Promise<void>;
}

export const createChartOfAccounts: (
  options: ChartOfAccountsOptions,
) => ChartOfAccountsService = () => notImplemented();
