import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import { TEST_FOREIGN_CURRENCY } from './test-ledger';
import { isZeroBalance, netOf, type AccountTotal } from './totals';

/**
 * What an account holds: cases the failure-path tests in
 * closing.failure.spec.ts do not reach.
 *
 * Every amount and id here is invented.
 */
const total = (overrides: Partial<AccountTotal>): AccountTotal => ({
  accountId: IDS.receivables,
  branchId: TEST_BRANCH_1,
  currency: TEST_FOREIGN_CURRENCY,
  debit: '0',
  credit: '0',
  amountTxn: '0',
  ...overrides,
});

describe('what an account holds', () => {
  it('is debits less credits, exactly', () => {
    expect(netOf(total({ debit: '0.30', credit: '0.10' })).toString()).toBe(
      '0.2',
    );
    expect(netOf(total({ debit: '10', credit: '75.5' })).toString()).toBe(
      '-65.5',
    );
  });

  it('is something when the books show an amount though no foreign money is left', () => {
    // What a payment at another rate leaves, until it is revalued.
    expect(isZeroBalance([total({ debit: '5.00', amountTxn: '0' })])).toBe(
      false,
    );
    expect(isZeroBalance([total({ credit: '0.01', amountTxn: '0' })])).toBe(
      false,
    );
  });
});
