/**
 * What the ledger's tables need beyond their definition, as SQL for the
 * migration that creates them.
 *
 * Needs Henson's line-by-line review.
 *
 * 1. Journals are written once. UPDATE, DELETE and TRUNCATE on `journals`
 *    and `journal_lines` are taken away from the app role, so no code path
 *    of a service can change the books, whatever it is asked to do.
 *
 * 2. A journal balances. A trigger refuses a transaction that would leave
 *    a journal with fewer than two lines or with debits that differ from
 *    its credits. It runs when the transaction commits, since a journal
 *    and its lines are written in several statements. The use cases check
 *    this before writing; the trigger holds whatever code writes.
 */
export interface LedgerIntegrityOptions {
  /** The schema the ledger's tables are in. */
  schema: string;
  /** The role services connect as. */
  appRole: string;
}

/**
 * Nothing yet: the failure-path tests that name these statements were
 * merged first, and fail until the implementation writes them. It gives an
 * empty list, and does not throw, so that a test's set-up can run and each
 * test fail on its own.
 */
export const ledgerIntegrityStatements: (
  options: LedgerIntegrityOptions,
) => string[] = () => [];
