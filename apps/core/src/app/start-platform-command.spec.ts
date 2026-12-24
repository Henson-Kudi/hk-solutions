import { STAFF_ERRORS, staffFailure } from '@hk/core/staff/domain';
import {
  runStartPlatform,
  type StartPlatformParts,
} from './start-platform-command';

/** The first administrator's command (ADR 0120). Every value is invented. */
const TOKEN = 'test-invite-token-0001';

const world = (
  startPlatform: StartPlatformParts['staff']['startPlatform'] = async () => ({
    inviteId: 'invite-1',
    token: TOKEN,
    expiresAt: '2026-12-28T10:00:00.000Z',
  }),
) => {
  const out: string[] = [];
  const logged: { level: string; message: string; fields: unknown }[] = [];
  let closed = 0;
  let made = 0;
  const run = (argv: string[]) =>
    runStartPlatform(
      {
        argv,
        out: (text) => out.push(text),
        log: {
          info: (message, fields) =>
            logged.push({ level: 'info', message, fields }),
          error: (message, fields) =>
            logged.push({ level: 'error', message, fields }),
        },
      },
      () => {
        made += 1;
        return {
          staff: { startPlatform },
          staffInviteLink: (token) => `https://admin.example.com/join#${token}`,
          close: async () => {
            closed += 1;
          },
        };
      },
    );
  return {
    run,
    out,
    logged,
    closed: () => closed,
    made: () => made,
  };
};

describe('the first administrator’s command', () => {
  it('invites, writes the link to the terminal only, and closes the database', async () => {
    const calls: unknown[] = [];
    const made = world(async (input) => {
      calls.push(input);
      return {
        inviteId: 'invite-1',
        token: TOKEN,
        expiresAt: '2026-12-28T10:00:00.000Z',
      };
    });
    const code = await made.run([
      '--email',
      'ada@example.test',
      '--name',
      'Ada Example',
    ]);
    expect(code).toBe(0);
    expect(calls).toEqual([{ email: 'ada@example.test', name: 'Ada Example' }]);
    expect(made.out.join('')).toContain(
      `https://admin.example.com/join#${TOKEN}`,
    );
    expect(made.logged).toEqual([
      {
        level: 'info',
        message: 'first administrator invited',
        fields: { inviteId: 'invite-1', expiresAt: '2026-12-28T10:00:00.000Z' },
      },
    ]);
    // Never the token, the link or the email in the log.
    const log = JSON.stringify(made.logged);
    expect(log).not.toContain(TOKEN);
    expect(log).not.toContain('ada@example.test');
    expect(made.closed()).toBe(1);
  });

  it('says how to use it, and touches nothing, without both an email and a name', async () => {
    for (const argv of [
      [],
      ['--email', 'ada@example.test'],
      ['--name', 'Ada Example'],
      ['--email', 'ada@example.test', '--name', 'Ada', '--role', 'boss'],
      ['ada@example.test'],
    ]) {
      const made = world();
      expect(await made.run(argv)).toBe(2);
      expect(made.out.join('')).toContain('Usage:');
      expect(made.made()).toBe(0);
    }
  });

  it('reports a refusal by its code, never the values given, and still closes', async () => {
    const made = world(async () => {
      throw staffFailure(
        STAFF_ERRORS.ALREADY_STARTED,
        'There is staff already: invite from the admin website.',
        'conflict',
      );
    });
    expect(
      await made.run(['--email', 'ada@example.test', '--name', 'Ada Example']),
    ).toBe(1);
    expect(made.out.join('')).toContain(STAFF_ERRORS.ALREADY_STARTED);
    expect(made.logged).toEqual([
      {
        level: 'error',
        message: 'first administrator not invited',
        fields: { code: STAFF_ERRORS.ALREADY_STARTED },
      },
    ]);
    expect(JSON.stringify(made.logged)).not.toContain('ada@example.test');
    expect(made.closed()).toBe(1);
  });
});
