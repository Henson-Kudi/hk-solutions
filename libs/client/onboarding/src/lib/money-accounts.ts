import type { AccountView, AddAccountRequest } from '@hk/contracts/core-api';
import type { LocalizedText } from '@hk/platform/universal';
import type { CountrySetup } from './country-setup';

/**
 * Where a business keeps its money, as accounts of its chart (part c2 of
 * plan row 4.3): tills, bank accounts and mobile money wallets.
 *
 * Each kind has a home: the account that plays its role in the country's
 * chart (cash.main, bank.main, mobile_money.main: 571, 521 and 552 in
 * Cameroon). The business's own accounts sit beneath it. The first takes
 * the home over, with its role; the next sit beside it.
 */
export const MONEY_KINDS = ['bank', 'mobile_money', 'cash'] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

const ROLE: Record<MoneyKind, string> = {
  bank: 'bank.main',
  mobile_money: 'mobile_money.main',
  cash: 'cash.main',
};

/** A kind the country's chart has, and the code of its home there. */
export interface MoneyHome {
  readonly kind: MoneyKind;
  readonly code: string;
}

/**
 * The kinds the country offers, in the order they are shown: those whose
 * role an account of its chart plays. The UAE's chart has no wallets.
 */
export function moneyHomes(country: CountrySetup): readonly MoneyHome[] {
  const template = country.chart.templates[0];
  const homes: MoneyHome[] = [];
  for (const kind of MONEY_KINDS) {
    const home = template?.accounts.find(
      (account) => account.systemRole === ROLE[kind],
    );
    if (home !== undefined) homes.push({ kind, code: home.code });
  }
  return homes;
}

/** The mobile money services of the country: the names a wallet takes. */
export function walletProviders(
  country: CountrySetup,
): readonly { readonly key: string; readonly name: LocalizedText }[] {
  return country.payments.filter((method) => method.kind === 'mobile_money');
}

/** An account the business added for its money. */
export interface MoneyAccount {
  readonly kind: MoneyKind;
  readonly account: AccountView;
}

/** The business's money accounts: those beneath each home, by code. */
export function moneyAccounts(
  homes: readonly MoneyHome[],
  chart: readonly AccountView[],
): readonly MoneyAccount[] {
  const found: MoneyAccount[] = [];
  for (const home of homes) {
    const parent = chart.find((account) => account.code === home.code);
    if (parent === undefined) continue;
    for (const account of chart)
      if (account.parentId === parent.id && account.status === 'ACTIVE')
        found.push({ kind: home.kind, account });
  }
  return found.sort(
    (a, b) =>
      MONEY_KINDS.indexOf(a.kind) - MONEY_KINDS.indexOf(b.kind) ||
      a.account.code.localeCompare(b.account.code),
  );
}

/**
 * The codes a new account beneath a home may take, in order: the home's
 * with a digit added (5711), then with its last 0 replaced (1111), as the
 * country's pattern allows.
 */
function candidateCodes(code: string, pattern: RegExp | undefined): string[] {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const codes = [
    ...digits.map((digit) => `${code}${digit}`),
    ...(code.endsWith('0')
      ? digits.map((digit) => `${code.slice(0, -1)}${digit}`)
      : []),
  ];
  return codes.filter((one) => pattern === undefined || pattern.test(one));
}

/**
 * What to ask core for to add a money account of a kind, or null when the
 * chart has no home for it or no code is left beneath it.
 */
export function planMoneyAccount(
  country: CountrySetup,
  chart: readonly AccountView[],
  kind: MoneyKind,
  name: { readonly en: string; readonly fr: string },
): AddAccountRequest | null {
  const home = moneyHomes(country).find((one) => one.kind === kind);
  const parent =
    home === undefined
      ? undefined
      : chart.find((account) => account.code === home.code);
  if (parent === undefined) return null;
  const taken = new Set(chart.map((account) => account.code));
  const code = candidateCodes(parent.code, country.chart.codePattern).find(
    (one) => !taken.has(one),
  );
  if (code === undefined) return null;
  // As core counts them: an archived sub-account has handed nothing on.
  const first = !chart.some(
    (account) => account.parentId === parent.id && account.status === 'ACTIVE',
  );
  return {
    code,
    name: { en: name.en, fr: name.fr },
    parentId: parent.id,
    // The first takes the home over: its role, and any balance it has.
    ...(first && parent.isPostable ? { takesOverParent: true } : {}),
  };
}
