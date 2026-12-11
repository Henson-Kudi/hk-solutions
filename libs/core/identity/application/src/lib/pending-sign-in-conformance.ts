import type { PendingSignIn } from '@hk/core/identity/domain';
import {
  expectEqual,
  expectRejection,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import type { PendingSignInRepository } from './ports';

/**
 * What every storage of pending sign-ins must do (ADR 0087, ADR 0088).
 * Each adapter's test file runs these against itself; every case starts
 * with empty storage. Every id and hash here is invented.
 */
export interface PendingSignInSubject {
  pendingSignIns: PendingSignInRepository;
  within: <T>(action: () => Promise<T>) => Promise<T>;
  ensureUser: (userId: string) => Promise<void>;
}

type PendingSignInCase = ConformanceCase<PendingSignInSubject>;

const PERSON = '018f0000-0000-7000-8000-00000000b0b1';
const T0 = '2026-12-11T10:00:00.123Z';

const pendingOf = (
  n: number,
  overrides: Partial<PendingSignIn> = {},
): PendingSignIn => ({
  id: `018f0000-0000-7000-8000-0000000c0c0${n}`,
  tokenHash: `pending-hash-${n}`,
  userId: PERSON,
  method: 'password',
  deviceName: `Phone ${n}`,
  checks: 0,
  createdAt: T0,
  expiresAt: '2026-12-11T10:05:00.123Z',
  ...overrides,
});

export const pendingSignInConformance: readonly PendingSignInCase[] = [
  {
    name: 'a pending sign-in is found by its token hash, exactly, and by nothing else',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { pendingSignIns, within } = subject;
      const byPassword = pendingOf(1);
      const byCode = pendingOf(2, { method: 'otp', deviceName: null });
      await within(() => pendingSignIns.create(byPassword));
      await within(() => pendingSignIns.create(byCode));
      expectEqual(
        await within(() =>
          pendingSignIns.findByTokenHash(byPassword.tokenHash),
        ),
        byPassword,
        'after a password',
      );
      expectEqual(
        await within(() => pendingSignIns.findByTokenHash(byCode.tokenHash)),
        byCode,
        'after a code',
      );
      expectEqual(
        await within(() => pendingSignIns.findByTokenHash(byPassword.id)),
        null,
        'its id is not its token hash',
      );
      expectEqual(
        await within(() => pendingSignIns.findByTokenHash('nothing')),
        null,
        'an unknown hash',
      );
    },
  },
  {
    name: 'a wrong code is counted on its own pending sign-in only',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { pendingSignIns, within } = subject;
      const one = pendingOf(1);
      const two = pendingOf(2);
      await within(() => pendingSignIns.create(one));
      await within(() => pendingSignIns.create(two));
      await within(() => pendingSignIns.recordCheck(one.id));
      await within(() => pendingSignIns.recordCheck(one.id));
      expectEqual(
        (await within(() => pendingSignIns.findByTokenHash(one.tokenHash)))
          ?.checks,
        2,
        'counted',
      );
      expectEqual(
        (await within(() => pendingSignIns.findByTokenHash(two.tokenHash)))
          ?.checks,
        0,
        'the other one',
      );
    },
  },
  {
    name: 'a pending sign-in is removed once',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { pendingSignIns, within } = subject;
      const pending = pendingOf(1);
      await within(() => pendingSignIns.create(pending));
      expectEqual(
        await within(() => pendingSignIns.remove(pending.id)),
        true,
        'the first time',
      );
      expectEqual(
        await within(() => pendingSignIns.remove(pending.id)),
        false,
        'the second time',
      );
      expectEqual(
        await within(() => pendingSignIns.findByTokenHash(pending.tokenHash)),
        null,
        'gone',
      );
    },
  },
  {
    name: 'nothing is kept when the unit of work fails',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { pendingSignIns, within } = subject;
      const pending = pendingOf(1);
      await within(() => pendingSignIns.create(pending));
      await expectRejection(
        () =>
          within(async () => {
            await pendingSignIns.recordCheck(pending.id);
            await pendingSignIns.remove(pending.id);
            throw new Error('rolled back');
          }),
        'a failing unit of work',
      );
      expectEqual(
        await within(() => pendingSignIns.findByTokenHash(pending.tokenHash)),
        pending,
        'as it was',
      );
    },
  },
];
