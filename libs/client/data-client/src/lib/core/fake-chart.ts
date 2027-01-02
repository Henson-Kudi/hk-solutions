import type {
  AccountAdded,
  AccountList,
  AccountView,
  AddAccountRequest,
} from '@hk/contracts/core-api';
import type { Place } from '../api-client';
import { ApiProblem } from '../errors';
import type {
  AccountsQuery,
  ChangeAccount,
  ChartPort,
  RenameAccount,
} from './chart-port';

const ID = (n: number) =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/** A made-up account: only what a test gives is set. */
export function fakeAccount(
  account: Pick<AccountView, 'id' | 'code'> & Partial<AccountView>,
): AccountView {
  return {
    name: { en: account.code, fr: account.code },
    type: 'ASSET',
    subtype: 'GENERAL',
    frameworkClass: null,
    parentId: null,
    isPostable: true,
    systemRole: null,
    locked: false,
    branchPolicy: 'INHERIT',
    allowedBranchIds: null,
    ownerBranchId: null,
    currency: null,
    status: 'ACTIVE',
    version: 1,
    ...account,
  };
}

/** An account of a country's chart template, as far as a fake needs it. */
export interface FakeTemplateAccount {
  readonly code: string;
  readonly name?: { readonly en: string; readonly fr: string };
  readonly type?: AccountView['type'];
  readonly subtype: string;
  readonly parentCode?: string;
  readonly systemRole?: string;
  readonly locked?: boolean;
  readonly currency?: string;
}

/**
 * A business's chart as core lists it once its books are set up from a
 * template: an account with a role postable, a group above it not.
 */
export function fakeChartFromTemplate(
  template: readonly FakeTemplateAccount[],
): AccountView[] {
  const byCode = new Map<string, AccountView>();
  const parents = new Set(
    template.flatMap((one) =>
      one.parentCode === undefined ? [] : [one.parentCode],
    ),
  );
  template.forEach((one, index) => {
    const parent =
      one.parentCode === undefined ? undefined : byCode.get(one.parentCode);
    byCode.set(
      one.code,
      fakeAccount({
        id: ID(0x5000 + index),
        code: one.code,
        name: one.name ?? {
          en: `Account ${one.code}`,
          fr: `Compte ${one.code}`,
        },
        type: one.type ?? 'ASSET',
        subtype: one.subtype,
        parentId: parent?.id ?? null,
        isPostable: !parents.has(one.code),
        systemRole: one.systemRole ?? null,
        locked: one.locked ?? one.systemRole !== undefined,
        currency: one.currency ?? null,
      }),
    );
  });
  return [...byCode.values()];
}

export interface FakeChartOptions {
  /**
   * The chart a business has when a test gave it none: its country's
   * template, once its books are set up. Left out, such a business is
   * refused as another's.
   */
  readonly chartFor?: (
    businessId: string,
  ) => readonly AccountView[] | undefined;
}

/**
 * Core's chart for the screens' tests and stories, in memory, with core's
 * rules for adding beneath an account in use: the first account beneath
 * one that holds a role must take it over, and the role moves down to it.
 */
export class FakeChart implements ChartPort {
  /** The methods called, in order: what a test checks was asked. */
  readonly calls: (keyof ChartPort)[] = [];
  /** The accounts added, as they were asked for. */
  readonly added: AddAccountRequest[] = [];
  private readonly charts = new Map<string, AccountView[]>();
  private readonly byKey = new Map<string, unknown>();
  private next = 1;
  /** Set to refuse the next change, once, with this code. */
  refuseNext: string | null = null;
  /** Accounts the ledger says hold money: archiving them is refused. */
  readonly withBalance = new Set<string>();
  /** Accounts the ledger has postings on: their currency stays. */
  readonly withPostings = new Set<string>();

  constructor(private readonly options: FakeChartOptions = {}) {}

  /** Gives a business its chart. */
  set(businessId: string, accounts: readonly AccountView[]): void {
    this.charts.set(
      businessId,
      accounts.map((account) => ({ ...account })),
    );
  }

  /** The business's chart as it stands, for a test to look at. */
  chartOf(businessId: string): readonly AccountView[] {
    return this.charts.get(businessId) ?? [];
  }

  private held(place: Place): AccountView[] {
    let chart = this.charts.get(place.businessId);
    if (chart === undefined) {
      const start = this.options.chartFor?.(place.businessId);
      if (start !== undefined) {
        this.set(place.businessId, start);
        chart = this.charts.get(place.businessId);
      }
    }
    if (chart === undefined)
      throw new ApiProblem({ status: 403, code: 'IDENTITY_ACCESS_DENIED' });
    return chart;
  }

  private refusal(): void {
    const code = this.refuseNext;
    if (code === null) return;
    this.refuseNext = null;
    throw new ApiProblem({ status: 422, code });
  }

  async accounts(
    place: Place,
    _signal?: AbortSignal,
    query?: AccountsQuery,
  ): Promise<AccountList> {
    this.calls.push('accounts');
    const accounts = [...this.held(place)]
      .filter(
        (account) =>
          query?.includeArchived === true || account.status === 'ACTIVE',
      )
      .sort((a, b) => a.code.localeCompare(b.code))
      // Copies, as over the wire: a later change must not reach them.
      .map((account) => ({ ...account }));
    return { accounts };
  }

  async addAccount(
    place: Place,
    request: AddAccountRequest,
    idempotencyKey: string,
  ): Promise<AccountAdded> {
    this.calls.push('addAccount');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again as AccountAdded;
    const chart = this.held(place);
    this.refusal();
    if (chart.some((account) => account.code === request.code))
      throw new ApiProblem({ status: 409, code: 'ACCOUNTS_CODE_TAKEN' });
    const parent =
      request.parentId == null
        ? null
        : chart.find((account) => account.id === request.parentId);
    if (parent === undefined)
      throw new ApiProblem({ status: 404, code: 'ACCOUNTS_PARENT_NOT_FOUND' });
    if (parent?.status === 'ARCHIVED')
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_PARENT_ARCHIVED' });
    const children = parent
      ? chart.filter((account) => account.parentId === parent.id)
      : [];
    const inUse =
      parent !== null &&
      (parent.systemRole !== null || this.withPostings.has(parent.id));
    if (request.takesOverParent === true && children.length > 0)
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_HEIR_NOT_NEEDED' });
    if (inUse && request.takesOverParent !== true)
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_PARENT_NEEDS_HEIR' });

    const role = inUse ? parent.systemRole : null;
    const account = fakeAccount({
      id: ID(0xac00 + this.next++),
      code: request.code,
      name: request.name,
      type: request.type ?? parent?.type ?? 'ASSET',
      subtype: request.subtype ?? parent?.subtype ?? 'GENERAL',
      parentId: parent?.id ?? null,
      systemRole: role,
      locked: role !== null && parent?.locked === true,
      currency: request.currency ?? null,
    });
    if (parent) {
      Object.assign(parent, {
        isPostable: false,
        systemRole: null,
        version: parent.version + 1,
      });
    }
    chart.push(account);
    this.added.push(request);
    const answer: AccountAdded = {
      account: { ...account },
      takeover:
        parent && inUse
          ? { fromAccountId: parent.id, role, balanceMoved: false }
          : null,
    };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }

  async renameAccount(
    place: Place,
    accountId: string,
    change: RenameAccount,
    idempotencyKey: string,
  ): Promise<AccountView> {
    this.calls.push('renameAccount');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again as AccountView;
    const chart = this.held(place);
    this.refusal();
    const account = chart.find((one) => one.id === accountId);
    if (account === undefined)
      throw new ApiProblem({ status: 404, code: 'ACCOUNTS_ACCOUNT_NOT_FOUND' });
    if (account.version !== change.version)
      throw new ApiProblem({ status: 409, code: 'ACCOUNTS_CHANGED_MEANWHILE' });
    Object.assign(account, { name: change.name, version: account.version + 1 });
    const answer = { ...account };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }

  private found(chart: AccountView[], accountId: string): AccountView {
    const account = chart.find((one) => one.id === accountId);
    if (account === undefined)
      throw new ApiProblem({ status: 404, code: 'ACCOUNTS_ACCOUNT_NOT_FOUND' });
    return account;
  }

  async changeAccount(
    place: Place,
    accountId: string,
    change: ChangeAccount,
    idempotencyKey: string,
  ): Promise<AccountView> {
    this.calls.push('changeAccount');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again as AccountView;
    const chart = this.held(place);
    this.refusal();
    const account = this.found(chart, accountId);
    if (account.version !== change.version)
      throw new ApiProblem({ status: 409, code: 'ACCOUNTS_CHANGED_MEANWHILE' });
    if (account.status === 'ARCHIVED')
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_ARCHIVED' });
    if (
      change.code !== undefined &&
      change.code !== account.code &&
      account.locked
    )
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_LOCKED' });
    if (
      change.code !== undefined &&
      chart.some((one) => one.code === change.code && one.id !== account.id)
    )
      throw new ApiProblem({ status: 409, code: 'ACCOUNTS_CODE_TAKEN' });
    if (
      change.currency !== undefined &&
      change.currency !== account.currency &&
      this.withPostings.has(account.id)
    )
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_CURRENCY_FIXED' });
    const policy = change.branchPolicy ?? account.branchPolicy;
    const allowed =
      change.allowedBranchIds === undefined
        ? account.allowedBranchIds
        : change.allowedBranchIds;
    if (
      (policy === 'BRANCH_RESTRICTED') !==
      (allowed !== null && allowed.length > 0)
    )
      throw new ApiProblem({
        status: 422,
        code: 'ACCOUNTS_BRANCH_POLICY_INVALID',
      });
    Object.assign(
      account,
      Object.fromEntries(
        Object.entries(change).filter(
          ([field, value]) => field !== 'version' && value !== undefined,
        ),
      ),
      { version: account.version + 1 },
    );
    const answer = { ...account };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }

  async archiveAccount(
    place: Place,
    accountId: string,
    idempotencyKey: string,
  ): Promise<AccountView> {
    this.calls.push('archiveAccount');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again as AccountView;
    const chart = this.held(place);
    this.refusal();
    const account = this.found(chart, accountId);
    if (account.status === 'ARCHIVED')
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_ARCHIVED' });
    if (account.locked)
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_LOCKED' });
    if (account.systemRole !== null)
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_HOLDS_ROLE' });
    if (
      chart.some(
        (one) => one.parentId === account.id && one.status === 'ACTIVE',
      )
    )
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_HAS_CHILDREN' });
    if (this.withBalance.has(account.id))
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_BALANCE_NOT_ZERO' });
    Object.assign(account, {
      status: 'ARCHIVED',
      version: account.version + 1,
    });
    const answer = { ...account };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }

  async restoreAccount(
    place: Place,
    accountId: string,
    idempotencyKey: string,
  ): Promise<AccountView> {
    this.calls.push('restoreAccount');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again as AccountView;
    const chart = this.held(place);
    this.refusal();
    const account = this.found(chart, accountId);
    const parent = chart.find((one) => one.id === account.parentId);
    if (parent?.status === 'ARCHIVED')
      throw new ApiProblem({ status: 422, code: 'ACCOUNTS_PARENT_ARCHIVED' });
    Object.assign(account, { status: 'ACTIVE', version: account.version + 1 });
    const answer = { ...account };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }
}
