import { isDomainError } from '@hk/platform/universal';

/**
 * The registration index's backfill (ADR 0141): a command an operator runs
 * on the server, after migration 0021, and again after changing
 * REGISTRATION_INDEX_KEY. It visits every business in turn, each inside its
 * own wall, and writes its ID numbers' fingerprints, as saving the business
 * does. Safe to run again: each business's lines are replaced.
 *
 *   node index-registrations.js
 *
 * It writes counts only, to the terminal and the log: never a number, a
 * name or an id.
 */

export interface IndexRegistrationsIo {
  /** The command's arguments, without node and the script. */
  argv: readonly string[];
  /** The operator's terminal. */
  out: (text: string) => void;
  /** The service log. */
  log: {
    info: (message: string, fields: Record<string, unknown>) => void;
    error: (message: string, fields: Record<string, unknown>) => void;
  };
}

export interface IndexRegistrationsParts {
  indexEveryRegistration: () => Promise<{ indexed: number; missing: number }>;
  close: () => Promise<void>;
}

const USAGE = 'Usage: node index-registrations.js\n';

/** Runs the command and gives the exit code. */
export const runIndexRegistrations = async (
  io: IndexRegistrationsIo,
  makeParts: () => IndexRegistrationsParts,
): Promise<number> => {
  if (io.argv.length > 0) {
    io.out(USAGE);
    return 2;
  }
  const parts = makeParts();
  try {
    const { indexed, missing } = await parts.indexEveryRegistration();
    io.log.info('registration index filled', { indexed, missing });
    io.out(
      [
        `Indexed the ID numbers of ${indexed} businesses.`,
        ...(missing > 0
          ? [
              `${missing} businesses named by memberships were not found: see ADR 0141.`,
            ]
          : []),
        '',
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    // What went wrong, never a value: the code of a refusal, or the error.
    if (isDomainError(error)) {
      io.log.error('registration index not filled', { code: error.code });
      io.out(`Refused: ${error.message} (${error.code})\n`);
    } else {
      io.log.error('registration index not filled', { err: error });
      io.out('Failed: see the log. Running it again is safe.\n');
    }
    return 1;
  } finally {
    await parts.close();
  }
};
