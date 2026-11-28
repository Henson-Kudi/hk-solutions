/**
 * What the use cases and the storage of the chart of accounts do until
 * their implementation lands.
 *
 * This is a money-path row (plan row 3.4), so its failure-path tests were
 * written, reviewed and merged first. Each function has its final name,
 * parameters and result, and throws.
 */
export const notImplemented = (): never => {
  throw new Error(
    'core/accounts use cases and storage are not implemented yet (plan row 3.4).',
  );
};
