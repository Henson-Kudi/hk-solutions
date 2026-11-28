/**
 * What every function of the ledger does until its implementation lands.
 *
 * Plan row 3.5 is the ledger's failure-path tests, written, reviewed and
 * merged first. Each function has its final name, parameters and result,
 * and throws. Row 3.6 implements them.
 */
export const notImplemented = (): never => {
  throw new Error('core/ledger is not implemented yet (plan row 3.6).');
};
