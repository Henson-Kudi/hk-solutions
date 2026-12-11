import type { Authenticator } from '@hk/core/identity/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import type { AuthenticatorRepository, BackupCodeRepository } from './ports';

/**
 * What every storage of authenticators and backup codes must do (ADR
 * 0087). Each adapter's test file runs these against itself; every case
 * starts with empty storage. Every id and hash here is invented.
 */
export interface AuthenticatorStorageSubject {
  authenticators: AuthenticatorRepository;
  backupCodes: BackupCodeRepository;
  within: <T>(action: () => Promise<T>) => Promise<T>;
  ensureUser: (userId: string) => Promise<void>;
}

type AuthenticatorStorageCase = ConformanceCase<AuthenticatorStorageSubject>;

const PERSON_A = '018f0000-0000-7000-8000-00000000a0a1';
const PERSON_B = '018f0000-0000-7000-8000-00000000a0a2';
const T0 = '2026-12-11T10:00:00.123Z';
const T1 = '2026-12-11T10:01:00.456Z';

const pendingOf = (userId: string): Authenticator => ({
  userId,
  status: 'pending',
  secret: { ciphertext: 'c2VhbGVkLXNlY3JldA', keyId: 'key-1' },
  checkedAt: null,
  checks: 0,
  lastStep: null,
  createdAt: T0,
  confirmedAt: null,
  expiresAt: '2026-12-11T10:10:00.123Z',
});

const hashes = (prefix: string): string[] =>
  Array.from({ length: 3 }, (_, i) => `${prefix}-hash-${i}`);

const people = async (subject: AuthenticatorStorageSubject): Promise<void> => {
  await subject.ensureUser(PERSON_A);
  await subject.ensureUser(PERSON_B);
};

export const authenticatorStorageConformance: readonly AuthenticatorStorageCase[] =
  [
    {
      name: 'an authenticator is found as it was saved, pending or on, and saving again replaces it',
      run: async (subject) => {
        await people(subject);
        const { authenticators, within } = subject;
        const pending = pendingOf(PERSON_A);
        await within(() => authenticators.save(pending));
        expectEqual(
          await within(() => authenticators.find(PERSON_A)),
          pending,
          'pending',
        );
        const on: Authenticator = {
          ...pending,
          status: 'active',
          checkedAt: T1,
          lastStep: 59_032_667_123,
          confirmedAt: T1,
          expiresAt: null,
        };
        await within(() => authenticators.save(on));
        expectEqual(
          await within(() => authenticators.find(PERSON_A)),
          on,
          'on',
        );
        expectEqual(
          await within(() => authenticators.find(PERSON_B)),
          null,
          "another person's",
        );
      },
    },
    {
      name: 'an authenticator is removed once',
      run: async (subject) => {
        await people(subject);
        const { authenticators, within } = subject;
        await within(() => authenticators.save(pendingOf(PERSON_A)));
        expectEqual(
          await within(() => authenticators.remove(PERSON_A)),
          true,
          'first',
        );
        expectEqual(
          await within(() => authenticators.remove(PERSON_A)),
          false,
          'second',
        );
      },
    },
    {
      name: 'prepared backup codes wait apart from the working ones, and replace them when turned on',
      run: async (subject) => {
        await people(subject);
        const { backupCodes, within } = subject;
        expectEqual(
          await within(() => backupCodes.pendingSince(PERSON_A)),
          null,
          'nothing prepared',
        );
        await within(() => backupCodes.prepare(PERSON_A, hashes('old'), T0));
        await within(() => backupCodes.activate(PERSON_A));
        expectEqual(
          await within(() => backupCodes.left(PERSON_A)),
          3,
          'old on',
        );

        await within(() => backupCodes.prepare(PERSON_A, hashes('new'), T1));
        expectEqual(
          await within(() => backupCodes.pendingSince(PERSON_A)),
          T1,
          'prepared at',
        );
        // Waiting: the old ones work, the new ones do not.
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'new-hash-0', T1)),
          false,
          'a waiting code',
        );
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'old-hash-0', T1)),
          true,
          'an old code before',
        );

        await within(() => backupCodes.activate(PERSON_A));
        expectEqual(
          await within(() => backupCodes.pendingSince(PERSON_A)),
          null,
          'none waiting after',
        );
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'old-hash-1', T1)),
          false,
          'an old code after',
        );
        expectEqual(
          await within(() => backupCodes.left(PERSON_A)),
          3,
          'new on',
        );
      },
    },
    {
      name: 'preparing again replaces what was waiting, and nothing else',
      run: async (subject) => {
        await people(subject);
        const { backupCodes, within } = subject;
        await within(() => backupCodes.prepare(PERSON_A, hashes('first'), T0));
        await within(() => backupCodes.prepare(PERSON_A, hashes('second'), T1));
        await within(() => backupCodes.activate(PERSON_A));
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'first-hash-0', T1)),
          false,
          'the first set',
        );
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'second-hash-0', T1)),
          true,
          'the second set',
        );
      },
    },
    {
      name: 'a backup code works once, for its own person only',
      run: async (subject) => {
        await people(subject);
        const { backupCodes, within } = subject;
        await within(() => backupCodes.prepare(PERSON_A, hashes('a'), T0));
        await within(() => backupCodes.activate(PERSON_A));
        expectEqual(
          await within(() => backupCodes.use(PERSON_B, 'a-hash-0', T1)),
          false,
          'by another person',
        );
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'a-hash-0', T1)),
          true,
          'first',
        );
        expectEqual(
          await within(() => backupCodes.use(PERSON_A, 'a-hash-0', T1)),
          false,
          'second',
        );
        expectEqual(await within(() => backupCodes.left(PERSON_A)), 2, 'left');
      },
    },
    {
      name: "removing a person's codes leaves everyone else's",
      run: async (subject) => {
        await people(subject);
        const { backupCodes, within } = subject;
        await within(() => backupCodes.prepare(PERSON_A, hashes('a'), T0));
        await within(() => backupCodes.activate(PERSON_A));
        await within(() => backupCodes.prepare(PERSON_A, hashes('a2'), T1));
        await within(() => backupCodes.prepare(PERSON_B, hashes('b'), T0));
        await within(() => backupCodes.activate(PERSON_B));
        await within(() => backupCodes.removeAll(PERSON_A));
        expectEqual(await within(() => backupCodes.left(PERSON_A)), 0, 'A');
        expectEqual(
          await within(() => backupCodes.pendingSince(PERSON_A)),
          null,
          'A waiting',
        );
        expectEqual(await within(() => backupCodes.left(PERSON_B)), 3, 'B');
      },
    },
  ];
