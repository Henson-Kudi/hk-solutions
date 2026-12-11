import type { RecoveryRequest } from '@hk/core/identity/domain';
import {
  expectEqual,
  expectRejection,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import type { RecoveryRepository } from './ports';

/**
 * What every storage of recoveries must do (ADR 0087, ADR 0090). Each
 * adapter's test file runs these against itself; every case starts with
 * empty storage. Every id, hash and phone number here is invented.
 */
export interface RecoverySubject {
  recoveries: RecoveryRepository;
  within: <T>(action: () => Promise<T>) => Promise<T>;
  ensureUser: (userId: string) => Promise<void>;
}

type RecoveryCase = ConformanceCase<RecoverySubject>;

const PERSON = '018f0000-0000-7000-8000-00000000d0d1';
const OTHER = '018f0000-0000-7000-8000-00000000d0d2';
const T0 = '2026-12-11T10:00:00.123Z';

const recoveryOf = (
  n: number,
  overrides: Partial<RecoveryRequest> = {},
): RecoveryRequest => ({
  id: `018f0000-0000-7000-8000-0000000e0e0${n}`,
  userId: PERSON,
  identifier: { kind: 'phone', value: '+237600000501' },
  cancelTokenHash: `cancel-hash-${n}`,
  status: 'open',
  startedAt: T0,
  readyAt: '2026-12-14T10:00:00.123Z',
  expiresAt: '2026-12-21T10:00:00.123Z',
  endedAt: null,
  cancelledBy: null,
  ...overrides,
});

export const recoveryConformance: readonly RecoveryCase[] = [
  {
    name: 'a recovery is found open for its person, and by its cancel hash, exactly',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      await subject.ensureUser(OTHER);
      const { recoveries, within } = subject;
      const byEmail = recoveryOf(1, {
        identifier: { kind: 'email', value: 'someone@example.test' },
      });
      await within(() => recoveries.create(byEmail));
      expectEqual(
        await within(() => recoveries.findOpen(PERSON)),
        byEmail,
        'open for the person',
      );
      expectEqual(
        await within(() => recoveries.findByCancelTokenHash('cancel-hash-1')),
        byEmail,
        'by its cancel hash',
      );
      expectEqual(
        await within(() => recoveries.findOpen(OTHER)),
        null,
        'not for another person',
      );
      expectEqual(
        await within(() => recoveries.findByCancelTokenHash(byEmail.id)),
        null,
        'its id is not its cancel hash',
      );
    },
  },
  {
    name: 'a person has at most one open recovery, and another person is not held up',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      await subject.ensureUser(OTHER);
      const { recoveries, within } = subject;
      await within(() => recoveries.create(recoveryOf(1)));
      await expectRejection(
        () => within(() => recoveries.create(recoveryOf(2))),
        'a second open one for the same person',
      );
      await within(() => recoveries.create(recoveryOf(3, { userId: OTHER })));
      expectEqual(
        (await within(() => recoveries.findOpen(OTHER)))?.id,
        recoveryOf(3).id,
        'the other person',
      );
    },
  },
  {
    name: 'ending a recovery works once, and frees the person to start another',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { recoveries, within } = subject;
      const first = recoveryOf(1);
      await within(() => recoveries.create(first));
      const ending = {
        status: 'cancelled' as const,
        at: '2026-12-11T11:00:00.456Z',
        cancelledBy: 'link' as const,
      };
      expectEqual(
        await within(() => recoveries.end(first.id, ending)),
        true,
        'the first end',
      );
      expectEqual(
        await within(() =>
          recoveries.end(first.id, {
            status: 'completed',
            at: '2026-12-11T12:00:00.000Z',
            cancelledBy: null,
          }),
        ),
        false,
        'a second end changes nothing',
      );
      expectEqual(
        await within(() => recoveries.findByCancelTokenHash('cancel-hash-1')),
        {
          ...first,
          status: 'cancelled',
          endedAt: ending.at,
          cancelledBy: 'link',
        },
        'as it ended the first time',
      );
      expectEqual(
        await within(() => recoveries.findOpen(PERSON)),
        null,
        'none open',
      );
      expectEqual(
        await within(() =>
          recoveries.end('018f0000-0000-7000-8000-0000000e0e09', ending),
        ),
        false,
        'an unknown id',
      );
      await within(() => recoveries.create(recoveryOf(2)));
      expectEqual(
        (await within(() => recoveries.findOpen(PERSON)))?.id,
        recoveryOf(2).id,
        'another may start',
      );
    },
  },
  {
    name: 'the last cancel is the latest cancelled one, not a completed or expired one',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      await subject.ensureUser(OTHER);
      const { recoveries, within } = subject;
      expectEqual(
        await within(() => recoveries.lastCancelledAt(PERSON)),
        null,
        'none yet',
      );
      const ends: Array<
        [number, 'cancelled' | 'completed' | 'expired', string]
      > = [
        [1, 'cancelled', '2026-12-12T09:00:00.000Z'],
        [2, 'cancelled', '2026-12-13T09:00:00.000Z'],
        [3, 'expired', '2026-12-14T09:00:00.000Z'],
        [4, 'completed', '2026-12-15T09:00:00.000Z'],
      ];
      for (const [n, status, at] of ends) {
        await within(() => recoveries.create(recoveryOf(n)));
        await within(() =>
          recoveries.end(recoveryOf(n).id, {
            status,
            at,
            cancelledBy: status === 'cancelled' ? 'session' : null,
          }),
        );
      }
      await within(() => recoveries.create(recoveryOf(5, { userId: OTHER })));
      await within(() =>
        recoveries.end(recoveryOf(5).id, {
          status: 'cancelled',
          at: '2026-12-16T09:00:00.000Z',
          cancelledBy: 'link',
        }),
      );
      expectEqual(
        await within(() => recoveries.lastCancelledAt(PERSON)),
        '2026-12-13T09:00:00.000Z',
        'the latest cancel of this person',
      );
    },
  },
  {
    name: 'recoveries started are counted from a moment on, that moment included',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      await subject.ensureUser(OTHER);
      const { recoveries, within } = subject;
      const starts = [
        '2026-09-01T00:00:00.000Z',
        '2026-10-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      ];
      for (const [index, startedAt] of starts.entries()) {
        const n = index + 1;
        await within(() => recoveries.create(recoveryOf(n, { startedAt })));
        await within(() =>
          recoveries.end(recoveryOf(n).id, {
            status: 'expired',
            at: startedAt,
            cancelledBy: null,
          }),
        );
      }
      await within(() =>
        recoveries.create(
          recoveryOf(4, { userId: OTHER, startedAt: starts[2] as string }),
        ),
      );
      expectEqual(
        await within(() =>
          recoveries.countStartedSince(PERSON, '2026-10-01T00:00:00.000Z'),
        ),
        2,
        'from the second start on',
      );
      expectEqual(
        await within(() =>
          recoveries.countStartedSince(PERSON, '2026-11-01T00:00:00.001Z'),
        ),
        0,
        'after the last',
      );
    },
  },
  {
    name: 'what a unit of work wrote is gone when it fails',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { recoveries, within } = subject;
      await expectRejection(
        () =>
          within(async () => {
            await recoveries.create(recoveryOf(1));
            throw new Error('fails after writing');
          }),
        'the failing unit of work',
      );
      expectEqual(
        await within(() => recoveries.findOpen(PERSON)),
        null,
        'nothing kept',
      );
    },
  },
];
