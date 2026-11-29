import type { Decimal } from '@hk/platform/universal';
import { notImplemented } from './not-implemented';

/**
 * What an account holds, summed over time: for one branch, in the money of
 * one kind of document.
 *
 * `debit` and `credit` are in the functional currency. `amountTxn` is the
 * same in the documents' currency, signed: positive when debits are ahead.
 */
export interface AccountTotal {
  accountId: string;
  branchId: string;
  /** The currency of the documents the lines came from. */
  currency: string;
  debit: string;
  credit: string;
  amountTxn: string;
}

/** Debits less credits, in the functional currency. */
export const netOf: (total: AccountTotal) => Decimal = () => notImplemented();

/**
 * Whether an account holds nothing: in every currency, its debits equal its
 * credits and nothing is left in the documents' money. Branches are taken
 * together: an account is not kept open because two branches' balances
 * cancel out.
 */
export const isZeroBalance: (totals: readonly AccountTotal[]) => boolean = () =>
  notImplemented();
