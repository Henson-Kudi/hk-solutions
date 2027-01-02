import {
  CORE_LEDGER_ROUTES,
  openingBalancesPosted,
  openingBalancesView,
  startingMoneyPosted,
  startingMoneyView,
  type OpeningBalancesPosted,
  type OpeningBalancesView,
  type PostOpeningBalancesRequest,
  type PostStartingMoneyRequest,
  type StartingMoneyPosted,
  type StartingMoneyView,
} from '@hk/contracts/core-api';
import type { ApiClient, Place } from '../api-client';

/**
 * The business's ledger, as far as the apps write to it themselves: the
 * money its owners put in when it started (ADR 0142), or the balances it
 * brought from earlier records (ADR 0058). Everything else a product posts
 * through its events.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface LedgerPort {
  /** The starting money as it stands, or null. `accounts:view`. */
  startingMoney(place: Place, signal?: AbortSignal): Promise<StartingMoneyView>;
  /**
   * Records it, or replaces it once (`replaces`, the journal as it was
   * read). The same figures again post nothing. The owner, or
   * `accounts:opening_balances`.
   */
  postStartingMoney(
    place: Place,
    request: PostStartingMoneyRequest,
    idempotencyKey: string,
  ): Promise<StartingMoneyPosted>;
  /** The opening balances as they stand, or null. `accounts:view`. */
  openingBalances(
    place: Place,
    signal?: AbortSignal,
  ): Promise<OpeningBalancesView>;
  /**
   * Records them, or replaces them once (`replaces`, the journal as it was
   * read). The same balances again post nothing. The owner, or
   * `accounts:opening_balances`.
   */
  putOpeningBalances(
    place: Place,
    request: PostOpeningBalancesRequest,
    idempotencyKey: string,
  ): Promise<OpeningBalancesPosted>;
}

/** The port over the gateway, for the web. */
export function httpLedger(client: ApiClient): LedgerPort {
  return {
    startingMoney: (place, signal) =>
      client.call(
        { method: 'GET', path: CORE_LEDGER_ROUTES.startingMoney, signal },
        startingMoneyView,
        { place },
      ),
    postStartingMoney: (place, request, idempotencyKey) =>
      client.call(
        {
          method: 'POST',
          path: CORE_LEDGER_ROUTES.startingMoney,
          body: request,
        },
        startingMoneyPosted,
        { place, idempotencyKey },
      ),
    openingBalances: (place, signal) =>
      client.call(
        { method: 'GET', path: CORE_LEDGER_ROUTES.openingBalances, signal },
        openingBalancesView,
        { place },
      ),
    putOpeningBalances: (place, request, idempotencyKey) =>
      client.call(
        {
          method: 'PUT',
          path: CORE_LEDGER_ROUTES.openingBalances,
          body: request,
        },
        openingBalancesPosted,
        { place, idempotencyKey },
      ),
  };
}
