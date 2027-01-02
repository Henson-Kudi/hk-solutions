import {
  ACCOUNT_ERRORS,
  instantiateTemplate,
  isVisibleInBranch,
  missingRoles,
  parseChartCsv,
  planAccountChange,
  planArchive,
  planChartImport,
  planDelete,
  planNewAccount,
  planRestore,
  planRoleAssignment,
  suggestRoleMapping,
  unmappedRoles,
  type Account,
  type AccountChanges,
  type NewAccountInput,
  type Takeover,
} from '@hk/core/accounts/domain';
import type { SystemRole } from '@hk/country-packs/kernel';
import {
  DomainError,
  type DomainErrorKind,
  type LocalizedText,
} from '@hk/platform/universal';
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
  missingRoles: { name: 'core.accounts.missing_roles', offline: false },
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

type ChartPermission =
  (typeof CHART_PERMISSIONS)[keyof typeof CHART_PERMISSIONS];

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

/** An account of a chart file, as read, for a person to choose from. */
export interface ChartImportAccount {
  code: string;
  name: { en: string; fr: string };
  /** As the file writes it: checked when the chart is imported. */
  type: string;
  parentCode: string | null;
  /** The role the file gives it, or null. */
  role: string | null;
  /** Whether it can take postings: no account of the file is beneath it. */
  isPostable: boolean;
}

export interface ChartImportPreview {
  /** How many accounts the file holds. */
  accounts: number;
  /** Each of them, in the file's order. */
  rows: ChartImportAccount[];
  /** The roles the business's products need that no account holds yet. */
  unmappedRoles: SystemRole[];
  /** For those roles, the accounts the country's template suggests, by code. */
  suggestedMapping: Record<string, string>;
}

/**
 * A role the business's products post to that no active account holds,
 * with the account of the country's template that holds it, if any.
 */
export interface MissingRole {
  role: SystemRole;
  template: { code: string; name: LocalizedText } | null;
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
   * The roles of `core` and of these products that no active account
   * holds: core's first, then each product's in the order given, each in
   * the pack's order, once (ADR 0145). Reads only. `accounts:view`.
   */
  missingRoles(
    input: InBusiness & { products: readonly string[] },
  ): Promise<MissingRole[]>;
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

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const denied = (): DomainError =>
  failure(
    ACCOUNT_ERRORS.ACCESS_DENIED,
    'You do not have access to do this.',
    'forbidden',
  );

const branchNotAllowed = (): DomainError =>
  failure(
    ACCOUNT_ERRORS.BRANCH_NOT_ALLOWED,
    'A branch may add accounts only beneath an account open to it, and change only its own.',
    'forbidden',
  );

const notFound = (): DomainError =>
  failure(
    ACCOUNT_ERRORS.ACCOUNT_NOT_FOUND,
    'The account was not found.',
    'not-found',
  );

const stale = (): DomainError =>
  failure(
    ACCOUNT_ERRORS.CHANGED_MEANWHILE,
    'It was changed by someone else. Read it again and retry.',
    'conflict',
  );

const chartExists = (): DomainError =>
  failure(
    ACCOUNT_ERRORS.CHART_EXISTS,
    'The business already has a chart of accounts.',
    'conflict',
  );

const importInvalid = (reason: string): DomainError =>
  failure(
    ACCOUNT_ERRORS.IMPORT_INVALID,
    'The file is not a chart of accounts this can read.',
    'validation',
    { reason, line: null },
  );

/** A mapping of roles to account codes, as plain text on both sides. */
const parseRoleMapping = (input: unknown): Record<string, string> => {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw importInvalid('mapping_invalid');
  }
  const mapping: Record<string, string> = {};
  for (const [role, code] of Object.entries(input)) {
    if (typeof code !== 'string') throw importInvalid('mapping_invalid');
    mapping[role] = code.trim();
  }
  return mapping;
};

const same = (a: Account, b: Account): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** The fields of an account that differ between two versions of it. */
const changedFields = (before: Account, after: Account): string[] =>
  (Object.keys(after) as (keyof Account)[])
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort();

export const createChartOfAccounts = (
  options: ChartOfAccountsOptions,
): ChartOfAccountsService => {
  const { accounts, ledger, profiles, gate, unitOfWork, newId, audit } =
    options;

  /** Runs `action` inside the business, for someone who may do it. */
  const within = <T>(
    input: InBusiness,
    needed: ChartPermission,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (!input.actor.isOwner && !input.actor.permissions.includes(needed)) {
        throw denied();
      }
      return action();
    });

  /**
   * The branch the person acts for, or null for the whole business. A
   * person limited to branches cannot act for the business, or for a
   * branch that is not theirs.
   */
  const actingFor = async (
    actor: Actor,
    asked: string | null | undefined,
  ): Promise<string | null> => {
    const branchId = asked ?? null;
    const limitedTo = actor.branchIds ?? null;
    if (
      limitedTo !== null &&
      (branchId === null || !limitedTo.includes(branchId))
    ) {
      throw branchNotAllowed();
    }
    if (branchId !== null && !(await gate.branchIsOpen(branchId))) {
      throw branchNotAllowed();
    }
    return branchId;
  };

  /** What only someone acting for the whole business may do. */
  const forBusinessOnly = (actor: Actor): void => {
    if ((actor.branchIds ?? null) !== null) throw branchNotAllowed();
  };

  /** A restricted account names branches the business has, and that are open. */
  const branchesAreOpen = async (
    account: Account,
    before: Account | null,
  ): Promise<void> => {
    const known = new Set(before?.allowedBranchIds ?? []);
    for (const branchId of account.allowedBranchIds ?? []) {
      if (!known.has(branchId) && !(await gate.branchIsOpen(branchId))) {
        throw failure(
          ACCOUNT_ERRORS.BRANCH_POLICY_INVALID,
          'An account can be restricted only to open branches of the business.',
          'validation',
        );
      }
    }
  };

  const record = async (
    input: InBusiness,
    action: 'create' | 'update' | 'delete',
    entity: { type: 'core.account' | 'core.chart'; id: string },
    details: Record<string, string | number | boolean | null | string[]>,
  ): Promise<void> => {
    await audit?.record(input.scope, {
      actorUserId: input.actor.userId,
      action,
      entityType: entity.type,
      entityId: entity.id,
      details,
    });
  };

  /**
   * The chart, locked, and the account a change is for. Someone acting for
   * a branch reaches only that branch's own accounts.
   */
  const open = async (
    input: OnAccount,
    branchId: string | null,
    options: { ownOnly: boolean },
  ): Promise<{ chart: Account[]; account: Account }> => {
    await accounts.lock();
    const chart = await accounts.list();
    const account = chart.find((item) => item.id === input.accountId);
    if (!account) throw notFound();
    if (
      options.ownOnly &&
      branchId !== null &&
      account.ownerBranchId !== branchId
    ) {
      throw branchNotAllowed();
    }
    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== account.version
    ) {
      throw stale();
    }
    return { chart, account };
  };

  const listAccounts: ChartOfAccountsService['listAccounts'] = (input) =>
    within(input, CHART_PERMISSIONS.view, async () => {
      const branchId = await actingFor(input.actor, input.branchId);
      const chart = await accounts.list();
      return chart.filter(
        (account) =>
          (input.includeArchived === true || account.status === 'ACTIVE') &&
          (branchId === null || isVisibleInBranch(chart, account, branchId)),
      );
    });

  /** Stores a first chart: refused when the business has one. */
  const storeFirstChart = async (
    input: InBusiness,
    make: () => Promise<{ chart: Account[]; source: string }>,
  ): Promise<Account[]> => {
    forBusinessOnly(input.actor);
    await accounts.lock();
    if ((await accounts.list()).length > 0) throw chartExists();
    const { chart, source } = await make();
    await accounts.insertMany(chart);
    await record(
      input,
      'create',
      { type: 'core.chart', id: input.scope.businessId },
      { source, accounts: chart.length },
    );
    return accounts.list();
  };

  const createChartFromTemplate: ChartOfAccountsService['createChartFromTemplate'] =
    (input) =>
      within(input, CHART_PERMISSIONS.create, () =>
        storeFirstChart(input, async () => {
          const profile = await profiles.current();
          const chart = instantiateTemplate(profile.template, newId, {
            codePattern: profile.codePattern,
          });
          if (!chart.ok) throw chart.error;
          const missing = missingRoles(chart.value, profile.requiredRoles);
          if (missing.length > 0) {
            // A mistake in the country's pack, not in the request.
            throw failure(
              ACCOUNT_ERRORS.CHART_INVALID,
              'The country template lacks a role the business needs.',
              'invariant',
              { count: missing.length, first: missing[0] ?? null },
            );
          }
          return {
            chart: chart.value,
            source: `template:${profile.template.key}`,
          };
        }),
      );

  const previewChartImport: ChartOfAccountsService['previewChartImport'] =
    async (input) => {
      const rows = parseChartCsv(input.csv);
      if (!rows.ok) throw rows.error;
      const mapping = parseRoleMapping(input.roleMapping);
      return within(input, CHART_PERMISSIONS.create, async () => {
        forBusinessOnly(input.actor);
        const profile = await profiles.current();
        const unmapped = unmappedRoles(
          rows.value,
          mapping,
          profile.requiredRoles,
        );
        const parents = new Set(rows.value.map((row) => row.parentCode));
        return {
          accounts: rows.value.length,
          rows: rows.value.map((row) => ({
            code: row.code,
            name: { en: row.nameEn, fr: row.nameFr },
            type: row.type,
            parentCode: row.parentCode,
            role: row.role,
            isPostable: !parents.has(row.code),
          })),
          unmappedRoles: unmapped,
          suggestedMapping: suggestRoleMapping(
            rows.value,
            profile.template,
            unmapped,
          ),
        };
      });
    };

  const importChart: ChartOfAccountsService['importChart'] = async (input) => {
    const rows = parseChartCsv(input.csv);
    if (!rows.ok) throw rows.error;
    const mapping = parseRoleMapping(input.roleMapping);
    return within(input, CHART_PERMISSIONS.create, () =>
      storeFirstChart(input, async () => {
        const profile = await profiles.current();
        const chart = planChartImport(rows.value, {
          newId,
          roleMapping: mapping,
          requiredRoles: profile.requiredRoles,
          codePattern: profile.codePattern,
        });
        if (!chart.ok) throw chart.error;
        return { chart: chart.value, source: 'import' };
      }),
    );
  };

  const addAccount: ChartOfAccountsService['addAccount'] = (input) =>
    within(input, CHART_PERMISSIONS.create, async () => {
      const branchId = await actingFor(input.actor, input.actingBranchId);
      await accounts.lock();
      const chart = await accounts.list();
      const profile = await profiles.current();
      const parentId = input.account.parentId ?? null;
      const parentHasPostings =
        parentId !== null && chart.some((account) => account.id === parentId)
          ? await ledger.hasPostings(parentId)
          : false;

      const plan = planNewAccount(
        chart,
        { ...input.account, parentId, id: newId() },
        {
          codePattern: profile.codePattern,
          parentHasPostings,
          actingBranchId: branchId,
        },
      );
      if (!plan.ok) throw plan.error;
      const { account, parentAfter, takeover } = plan.value;
      await branchesAreOpen(account, null);

      // The parent first: it gives up its role before the new account
      // takes it, and a role is never on two accounts, even for a moment.
      if (parentAfter) await accounts.update(parentAfter);
      await accounts.insertMany([account]);
      if (takeover?.reclassBalance) {
        await ledger.reclassBalance({
          fromAccountId: takeover.fromAccountId,
          toAccountId: takeover.toAccountId,
          actorUserId: input.actor.userId,
          idempotencyKey: `core:account:${takeover.toAccountId}:takeover`,
        });
      }
      await record(
        input,
        'create',
        { type: 'core.account', id: account.id },
        {
          code: account.code,
          parentId: account.parentId,
          branchId: account.ownerBranchId,
          tookOverRole: takeover?.role ?? null,
          reclassed: takeover?.reclassBalance ?? false,
        },
      );
      return { account, takeover };
    });

  const changeAccount: ChartOfAccountsService['changeAccount'] = (input) =>
    within(input, CHART_PERMISSIONS.update, async () => {
      const branchId = await actingFor(input.actor, input.actingBranchId);
      // Whose account it is, is the rules' to judge: they name the reason.
      const { chart, account } = await open(input, branchId, {
        ownOnly: false,
      });
      const profile = await profiles.current();
      const next = planAccountChange(chart, account.id, input.changes, {
        codePattern: profile.codePattern,
        hasPostings: await ledger.hasPostings(account.id),
        actingBranchId: branchId,
      });
      if (!next.ok) throw next.error;
      if (same(account, next.value)) return account;
      await branchesAreOpen(next.value, account);

      const saved = await accounts.update(next.value);
      await record(
        input,
        'update',
        { type: 'core.account', id: account.id },
        { code: saved.code, fields: changedFields(account, next.value) },
      );
      return saved;
    });

  const assignRole: ChartOfAccountsService['assignRole'] = (input) =>
    within(input, CHART_PERMISSIONS.update, async () => {
      forBusinessOnly(input.actor);
      await accounts.lock();
      const chart = await accounts.list();
      const profile = await profiles.current();
      const plan = planRoleAssignment(chart, input.role, input.accountId, {
        requiredRoles: profile.requiredRoles,
      });
      if (!plan.ok) throw plan.error;

      // The account that gives the role up first, for the same reason as
      // in addAccount.
      const previous = plan.value.previous
        ? await accounts.update(plan.value.previous)
        : null;
      const holder = plan.value.holder
        ? await accounts.update(plan.value.holder)
        : null;
      if (previous || holder) {
        await record(
          input,
          'update',
          { type: 'core.account', id: (holder ?? previous)?.id ?? '' },
          {
            role: String(input.role),
            from: previous?.code ?? null,
            to: holder?.code ?? null,
          },
        );
      }
      return { previous, holder };
    });

  const archiveAccount: ChartOfAccountsService['archiveAccount'] = (input) =>
    within(input, CHART_PERMISSIONS.archive, async () => {
      const branchId = await actingFor(input.actor, input.actingBranchId);
      const { chart, account } = await open(input, branchId, {
        ownOnly: true,
      });
      const plan = planArchive(chart, account.id, {
        balanceIsZero: await ledger.balanceIsZero(account.id),
      });
      if (!plan.ok) throw plan.error;
      if (same(account, plan.value.account)) return account;

      const saved = await accounts.update(plan.value.account);
      if (plan.value.parentAfter) await accounts.update(plan.value.parentAfter);
      await record(
        input,
        'update',
        { type: 'core.account', id: account.id },
        { code: account.code, fields: ['status'], status: 'ARCHIVED' },
      );
      return saved;
    });

  const restoreAccount: ChartOfAccountsService['restoreAccount'] = (input) =>
    within(input, CHART_PERMISSIONS.archive, async () => {
      const branchId = await actingFor(input.actor, input.actingBranchId);
      const { chart, account } = await open(input, branchId, {
        ownOnly: true,
      });
      const plan = planRestore(chart, account.id, {
        parentHasPostings:
          account.parentId !== null
            ? await ledger.hasPostings(account.parentId)
            : false,
      });
      if (!plan.ok) throw plan.error;
      if (same(account, plan.value.account)) return account;

      const saved = await accounts.update(plan.value.account);
      if (plan.value.parentAfter) await accounts.update(plan.value.parentAfter);
      await record(
        input,
        'update',
        { type: 'core.account', id: account.id },
        { code: account.code, fields: ['status'], status: 'ACTIVE' },
      );
      return saved;
    });

  const deleteAccount: ChartOfAccountsService['deleteAccount'] = (input) =>
    within(input, CHART_PERMISSIONS.archive, async () => {
      const branchId = await actingFor(input.actor, input.actingBranchId);
      const { chart, account } = await open(input, branchId, {
        ownOnly: true,
      });
      const plan = planDelete(chart, account.id, {
        hasPostings: await ledger.hasPostings(account.id),
      });
      if (!plan.ok) throw plan.error;

      await accounts.remove(account.id, account.version);
      if (plan.value.parentAfter) await accounts.update(plan.value.parentAfter);
      await record(
        input,
        'delete',
        { type: 'core.account', id: account.id },
        { code: account.code },
      );
    });

  const rolesMissing: ChartOfAccountsService['missingRoles'] = (input) =>
    within(input, CHART_PERMISSIONS.view, async () => {
      const profile = await profiles.current();
      const held = new Set(
        (await accounts.list())
          .filter((account) => account.status === 'ACTIVE')
          .flatMap((account) =>
            account.systemRole === null ? [] : [account.systemRole],
          ),
      );
      // Core's first, then each product's in the order asked, each once.
      const wanted = new Set<SystemRole>();
      for (const owner of ['core', ...input.products])
        for (const role of profile.productRoles[owner] ?? [])
          if (!held.has(role)) wanted.add(role);
      return [...wanted].map((role) => {
        const example = profile.template.accounts.find(
          (account) => account.systemRole === role,
        );
        return {
          role,
          template:
            example === undefined
              ? null
              : { code: example.code, name: example.name },
        };
      });
    });

  return {
    listAccounts,
    createChartFromTemplate,
    previewChartImport,
    importChart,
    missingRoles: rolesMissing,
    addAccount,
    changeAccount,
    assignRole,
    archiveAccount,
    restoreAccount,
    deleteAccount,
  };
};
