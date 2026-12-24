import { parseArgs } from 'node:util';
import type { StaffService } from '@hk/core/staff/application';
import { isDomainError } from '@hk/platform/universal';

/**
 * The first administrator's invitation (ADR 0120): a command an operator
 * runs on the server, once, while there is no staff at all. ADR 0087 asks
 * that two operators run it together, as for every break-glass command.
 *
 *   node start-platform.js --email ada@example.com --name "Ada Example"
 *
 * The link it makes is written to the operator's terminal and nowhere else:
 * never to the log, which only learns that an invitation was made, its id
 * and when it stops working. Run again before anyone joined, it makes the
 * earlier link stop working. Once there is staff, it refuses.
 */

export interface StartPlatformIo {
  /** The command's arguments, without node and the script. */
  argv: readonly string[];
  /** The operator's terminal. */
  out: (text: string) => void;
  /** The service log: no token, link or email ever reaches it. */
  log: {
    info: (message: string, fields: Record<string, unknown>) => void;
    error: (message: string, fields: Record<string, unknown>) => void;
  };
}

export interface StartPlatformParts {
  staff: Pick<StaffService, 'startPlatform'>;
  staffInviteLink: (token: string) => string;
  close: () => Promise<void>;
}

const USAGE =
  'Usage: node start-platform.js --email <work email> --name "<full name>"\n';

/** Runs the command and gives the exit code. */
export const runStartPlatform = async (
  io: StartPlatformIo,
  makeParts: () => StartPlatformParts,
): Promise<number> => {
  let email: string | undefined;
  let name: string | undefined;
  try {
    const { values } = parseArgs({
      args: [...io.argv],
      options: { email: { type: 'string' }, name: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    email = values.email;
    name = values.name;
  } catch {
    io.out(USAGE);
    return 2;
  }
  if (email === undefined || name === undefined) {
    io.out(USAGE);
    return 2;
  }

  const parts = makeParts();
  try {
    const invite = await parts.staff.startPlatform({ email, name });
    io.log.info('first administrator invited', {
      inviteId: invite.inviteId,
      expiresAt: invite.expiresAt,
    });
    io.out(
      [
        'The first administrator is invited.',
        `Give them this link, by a safe way, before ${invite.expiresAt}:`,
        '',
        parts.staffInviteLink(invite.token),
        '',
        'It works once. Running this again before they join replaces it.',
        '',
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    if (isDomainError(error)) {
      // A refusal, said to the operator: never the values given.
      io.out(`Refused: ${error.message} (${error.code})\n`);
      io.log.error('first administrator not invited', { code: error.code });
      return 1;
    }
    io.log.error('first administrator not invited', { err: error });
    io.out('Failed: see the log.\n');
    return 1;
  } finally {
    await parts.close();
  }
};
