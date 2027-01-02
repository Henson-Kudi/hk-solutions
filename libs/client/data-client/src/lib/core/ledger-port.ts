import {
  CORE_LEDGER_ROUTES,
  startingMoneyPosted,
  startingMoneyView,
  type PostStartingMoneyRequest,
  type StartingMoneyPosted,
  type StartingMoneyView,
} from '@hk/contracts/core-api';
import type { ApiClient, Place } from '../api-client';

/**
 * The business's ledger, as far as the apps write to it themselves: the
 * money its owners put in when it started (ADR 0142). Everything else a
 * product posts through its events.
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
  };
}
