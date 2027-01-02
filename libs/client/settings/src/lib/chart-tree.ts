import { inLanguage } from '@hk/client/i18n';
import type { AccountView } from '@hk/contracts/core-api';

/** An account in the chart's tree: how deep it sits, and whether it matched. */
export interface ChartRow {
  readonly id: string;
  readonly account: AccountView;
  /** 0 for an account with no parent in the list. */
  readonly depth: number;
  /** False for a parent kept only so a match below it keeps its place. */
  readonly isMatch: boolean;
}

/** All accounts, those of the balance sheet, or income and expenses. */
export type ChartView = 'all' | 'balance' | 'income';
export const CHART_VIEWS: readonly ChartView[] = ['all', 'balance', 'income'];

const BALANCE_SHEET: ReadonlySet<AccountView['type']> = new Set([
  'ASSET',
  'LIABILITY',
  'EQUITY',
]);

const inView = (account: AccountView, view: ChartView) =>
  view === 'all' || (view === 'balance') === BALANCE_SHEET.has(account.type);

/** Lower case, without accents: "Équipement" is found by "equip". */
const folded = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase();

const matches = (account: AccountView, search: string, locale: string) => {
  const wanted = folded(search.trim());
  if (wanted === '') return true;
  return (
    account.code.toLocaleLowerCase().startsWith(wanted) ||
    folded(inLanguage(account.name, locale)).includes(wanted)
  );
};

export interface ChartFilter {
  readonly search?: string;
  readonly view?: ChartView;
  readonly locale: string;
}

/**
 * The chart as a tree, each account beneath its parent, siblings by code.
 * An account that matches keeps its parents above it, shown as context.
 */
export function chartRows(
  accounts: readonly AccountView[],
  { search = '', view = 'all', locale }: ChartFilter,
): ChartRow[] {
  const ids = new Set(accounts.map((account) => account.id));
  const children = new Map<string | null, AccountView[]>();
  for (const account of accounts) {
    const parent =
      account.parentId !== null && ids.has(account.parentId)
        ? account.parentId
        : null;
    children.set(parent, [...(children.get(parent) ?? []), account]);
  }
  for (const list of children.values())
    list.sort((a, b) => a.code.localeCompare(b.code));

  const rows: ChartRow[] = [];
  // Returns whether the account or one beneath it matched.
  const visit = (account: AccountView, depth: number): boolean => {
    const isMatch = inView(account, view) && matches(account, search, locale);
    const at = rows.length;
    let below = false;
    for (const child of children.get(account.id) ?? [])
      below = visit(child, depth + 1) || below;
    if (isMatch || below)
      rows.splice(at, 0, { id: account.id, account, depth, isMatch });
    return isMatch || below;
  };
  for (const root of children.get(null) ?? []) visit(root, 0);
  return rows;
}

/** Who may use an account, worked out from it and the accounts above it. */
export type UsedIn =
  | { readonly kind: 'all' }
  | { readonly kind: 'extendable' }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'some'; readonly branchIds: readonly string[] }
  | { readonly kind: 'own'; readonly branchId: string };

/**
 * An account that inherits takes what the nearest account above it sets;
 * one at the top that inherits is used by every branch.
 */
export function usedIn(
  account: AccountView,
  accounts: readonly AccountView[],
): UsedIn {
  if (account.ownerBranchId !== null)
    return { kind: 'own', branchId: account.ownerBranchId };
  const byId = new Map(accounts.map((one) => [one.id, one]));
  let current: AccountView | undefined = account;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    switch (current.branchPolicy) {
      case 'BRANCH_EXTENDABLE':
        return { kind: 'extendable' };
      case 'HIDDEN_IN_BRANCHES':
        return { kind: 'hidden' };
      case 'BRANCH_RESTRICTED':
        return { kind: 'some', branchIds: current.allowedBranchIds ?? [] };
      case 'INHERIT':
        current =
          current.parentId === null ? undefined : byId.get(current.parentId);
    }
  }
  return { kind: 'all' };
}
