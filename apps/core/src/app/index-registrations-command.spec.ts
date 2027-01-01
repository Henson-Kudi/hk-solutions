import { DomainError } from '@hk/platform/universal';
import {
  runIndexRegistrations,
  type IndexRegistrationsParts,
} from './index-registrations-command';

/** The registration index's backfill (ADR 0141). Every value is invented. */
const world = (
  indexEveryRegistration: IndexRegistrationsParts['indexEveryRegistration'] = async () => ({
    indexed: 3,
    missing: 0,
  }),
) => {
  const out: string[] = [];
  const logged: { level: string; message: string; fields: unknown }[] = [];
  let closed = 0;
  let made = 0;
  const run = (argv: string[]) =>
    runIndexRegistrations(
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
          indexEveryRegistration,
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

describe('the registration index backfill command', () => {
  it('fills the index and says how many businesses, in counts only', async () => {
    const w = world();
    expect(await w.run([])).toBe(0);
    expect(w.out.join('')).toContain('3 businesses');
    expect(w.logged).toEqual([
      {
        level: 'info',
        message: 'registration index filled',
        fields: { indexed: 3, missing: 0 },
      },
    ]);
    expect(w.closed()).toBe(1);
  });

  it('says so when a business named by a membership was not found', async () => {
    const w = world(async () => ({ indexed: 2, missing: 1 }));
    expect(await w.run([])).toBe(0);
    expect(w.out.join('')).toContain('1 businesses named by memberships');
  });

  it('takes no arguments, and connects to nothing when given some', async () => {
    const w = world();
    expect(await w.run(['--all'])).toBe(2);
    expect(w.out.join('')).toContain('Usage');
    expect(w.made()).toBe(0);
  });

  it('fails with the code of a refusal, and closes what it opened', async () => {
    const w = world(async () => {
      throw new DomainError('REGISTRATION_INDEX_KEY_SHORT', 'Too short.', {
        kind: 'invariant',
      });
    });
    expect(await w.run([])).toBe(1);
    expect(w.logged).toEqual([
      {
        level: 'error',
        message: 'registration index not filled',
        fields: { code: 'REGISTRATION_INDEX_KEY_SHORT' },
      },
    ]);
    expect(w.closed()).toBe(1);
  });

  it('fails on anything else, says running it again is safe, and closes', async () => {
    const w = world(async () => {
      throw new Error('the database went away');
    });
    expect(await w.run([])).toBe(1);
    expect(w.out.join('')).toContain('Running it again is safe');
    expect(w.closed()).toBe(1);
  });
});
