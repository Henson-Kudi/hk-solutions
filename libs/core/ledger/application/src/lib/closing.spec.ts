import { ledgerTotalsConformance } from './closing-conformance';
import { createInMemoryLedgerStore } from './in-memory';

/**
 * What accounts hold, summed over time, on the in-memory storage. The
 * refusals, and the use cases built on it, are in closing.failure.spec.ts.
 */
describe('the in-memory storage sums what accounts hold', () => {
  for (const testCase of ledgerTotalsConformance) {
    it(testCase.name, () => testCase.run(createInMemoryLedgerStore()));
  }
});
