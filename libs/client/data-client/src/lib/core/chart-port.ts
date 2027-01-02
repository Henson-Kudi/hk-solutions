import {
  CORE_ACCOUNT_ROUTES,
  accountAdded,
  accountList,
  accountView,
  type AccountAdded,
  type AccountList,
  type AccountView,
  type AddAccountRequest,
  type ChangeAccountRequest,
} from '@hk/contracts/core-api';
import type { ApiClient, Place } from '../api-client';

/** A new name for an account, in each language, as it was read. */
export interface RenameAccount {
  readonly name: AddAccountRequest['name'];
  /** The version that was read: refused with 409 if it changed since. */
  readonly version: number;
}

/** What to change on an account, with the version that was read. */
export type ChangeAccount = ChangeAccountRequest;

/** Which accounts to list: those in use, or the archived ones too. */
export interface AccountsQuery {
  readonly includeArchived?: boolean;
}

/**
 * The business's chart of accounts, as the apps see it (ADR 0031): the
 * accounts, adding one beneath another, changing, archiving and restoring
 * one. Onboarding adds the business's tills, banks and wallets this way;
 * settings keeps the chart.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface ChartPort {
  /** The accounts in use, by code, or all of them. `accounts:view`. */
  accounts(
    place: Place,
    signal?: AbortSignal,
    query?: AccountsQuery,
  ): Promise<AccountList>;
  /**
   * Adds an account. `idempotencyKey` is the form's: sent again after an
   * ApiUnreachable, it adds one account, not two. The first beneath one in
   * use must take it over (`takesOverParent`), or it is refused with
   * ACCOUNTS_PARENT_NEEDS_HEIR. `accounts:create`.
   */
  addAccount(
    place: Place,
    request: AddAccountRequest,
    idempotencyKey: string,
  ): Promise<AccountAdded>;
  /** Gives an account a new name. `accounts:update`. */
  renameAccount(
    place: Place,
    accountId: string,
    change: RenameAccount,
    idempotencyKey: string,
  ): Promise<AccountView>;
  /**
   * Changes its names, code, currency or branch policy. A locked account
   * keeps its code; one with postings keeps its currency. `accounts:update`.
   */
  changeAccount(
    place: Place,
    accountId: string,
    change: ChangeAccount,
    idempotencyKey: string,
  ): Promise<AccountView>;
  /**
   * Closes it: refused while it holds money, a role, or open sub-accounts.
   * `accounts:archive`.
   */
  archiveAccount(
    place: Place,
    accountId: string,
    idempotencyKey: string,
  ): Promise<AccountView>;
  /** Opens it again. `accounts:archive`. */
  restoreAccount(
    place: Place,
    accountId: string,
    idempotencyKey: string,
  ): Promise<AccountView>;
}

/** The port over the gateway, for the web. */
export function httpChart(client: ApiClient): ChartPort {
  return {
    accounts: (place, signal, query) =>
      client.call(
        {
          method: 'GET',
          path: CORE_ACCOUNT_ROUTES.accounts,
          ...(query?.includeArchived === true
            ? { query: { includeArchived: 'true' } }
            : {}),
          signal,
        },
        accountList,
        { place },
      ),
    addAccount: (place, request, idempotencyKey) =>
      client.call(
        { method: 'POST', path: CORE_ACCOUNT_ROUTES.accounts, body: request },
        accountAdded,
        { place, idempotencyKey },
      ),
    renameAccount: (place, accountId, change, idempotencyKey) =>
      client.call(
        {
          method: 'PATCH',
          path: CORE_ACCOUNT_ROUTES.account.replace(':accountId', accountId),
          body: change,
        },
        accountView,
        { place, idempotencyKey },
      ),
    changeAccount: (place, accountId, change, idempotencyKey) =>
      client.call(
        {
          method: 'PATCH',
          path: CORE_ACCOUNT_ROUTES.account.replace(':accountId', accountId),
          body: change,
        },
        accountView,
        { place, idempotencyKey },
      ),
    archiveAccount: (place, accountId, idempotencyKey) =>
      client.call(
        {
          method: 'POST',
          path: CORE_ACCOUNT_ROUTES.archive.replace(':accountId', accountId),
        },
        accountView,
        { place, idempotencyKey },
      ),
    restoreAccount: (place, accountId, idempotencyKey) =>
      client.call(
        {
          method: 'POST',
          path: CORE_ACCOUNT_ROUTES.restore.replace(':accountId', accountId),
        },
        accountView,
        { place, idempotencyKey },
      ),
  };
}
