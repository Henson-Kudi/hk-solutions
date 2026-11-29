import { Decimal } from '@hk/platform/universal';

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
  /**
   * The contact the total belongs to, when each contact's share is asked
   * for (ADR 0034). Absent otherwise.
   */
  contactId?: string;
  debit: string;
  credit: string;
  amountTxn: string;
}

/** Debits less credits, in the functional currency. */
export const netOf = (total: AccountTotal): Decimal =>
  Decimal.from(total.debit).minus(total.credit);

/**
 * Whether an account holds nothing: in every currency, its debits equal its
 * credits and nothing is left in the documents' money. Branches are taken
 * together: an account is not kept open because two branches' balances
 * cancel out.
 */
export const isZeroBalance = (totals: readonly AccountTotal[]): boolean => {
  const byCurrency = new Map<string, { net: Decimal; txn: Decimal }>();
  for (const total of totals) {
    const sum = byCurrency.get(total.currency) ?? {
      net: Decimal.ZERO,
      txn: Decimal.ZERO,
    };
    byCurrency.set(total.currency, {
      net: sum.net.plus(netOf(total)),
      txn: sum.txn.plus(total.amountTxn),
    });
  }
  return [...byCurrency.values()].every(
    (sum) => sum.net.isZero() && sum.txn.isZero(),
  );
};
