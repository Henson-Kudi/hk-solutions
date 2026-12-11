import {
  NO_PASSWORD_ATTEMPTS,
  type StepUpStart,
} from '@hk/core/identity/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import type { StepUpLockoutRepository, StepUpStartRepository } from './ports';

/**
 * What every storage of step-up starts and step-up lockouts must do (ADR
 * 0086). Each adapter's test file runs these against itself; every case
 * starts with empty storage. Every id here is invented.
 */
export interface ActionStepUpStorageSubject {
  starts: StepUpStartRepository;
  lockouts: StepUpLockoutRepository;
  /** Runs storage calls in one unit of work, as a use case would. */
  within: <T>(action: () => Promise<T>) => Promise<T>;
  /** Makes sure a person exists, for storage that ties rows to them. */
  ensureUser: (userId: string) => Promise<void>;
}

type StepUpStorageCase = ConformanceCase<ActionStepUpStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const PERSON_A = id(0xa001);
const PERSON_B = id(0xa002);
const T0 = '2026-12-11T10:00:00.123Z';
const minutes = (n: number): string =>
  new Date(Date.parse(T0) + n * 60_000).toISOString();

const startOf = (
  n: number,
  overrides: Partial<StepUpStart> = {},
): StepUpStart => ({
  id: id(0x5000 + n),
  userId: PERSON_A,
  sessionId: id(0x6001),
  businessId: null,
  action: 'core.passkeys.remove',
  service: 'core',
  requestHash: 'ab'.repeat(32),
  idempotencyKey: `remove-${n}`,
  factor: 'code',
  passkeyChallenge: null,
  codeHash: 'cd'.repeat(32),
  answers: 0,
  createdAt: minutes(n),
  expiresAt: minutes(n + 5),
  ...overrides,
});

const people = async (subject: ActionStepUpStorageSubject): Promise<void> => {
  await subject.ensureUser(PERSON_A);
  await subject.ensureUser(PERSON_B);
};

export const actionStepUpStorageConformance: readonly StepUpStorageCase[] = [
  {
    name: 'a start is found exactly as it was stored, for the account or a business',
    run: async (subject) => {
      await people(subject);
      const { starts, within } = subject;
      const onAccount = startOf(1);
      const inBusiness = startOf(2, {
        businessId: id(0xb001),
        action: 'core.members.change_role',
        factor: 'passkey',
        passkeyChallenge: 'Y2hhbGxlbmdlLW9uZQ', // gitleaks:allow (made up for the tests)
        codeHash: null,
      });
      await within(() => starts.create(onAccount));
      await within(() => starts.create(inBusiness));
      expectEqual(
        await within(() => starts.find(onAccount.id)),
        onAccount,
        'the account action',
      );
      expectEqual(
        await within(() => starts.find(inBusiness.id)),
        inBusiness,
        'the business action',
      );
      expectEqual(
        await within(() => starts.find(id(0x5999))),
        null,
        'a start never made',
      );
    },
  },
  {
    name: 'the count of wrong answers is kept',
    run: async (subject) => {
      await people(subject);
      const { starts, within } = subject;
      const start = startOf(1);
      await within(() => starts.create(start));
      await within(() => starts.recordAnswer(start.id, 3));
      expectEqual(
        (await within(() => starts.find(start.id)))?.answers,
        3,
        'the answers',
      );
    },
  },
  {
    name: 'a start is removed once: the second time finds nothing',
    run: async (subject) => {
      await people(subject);
      const { starts, within } = subject;
      const start = startOf(1);
      await within(() => starts.create(start));
      expectEqual(await within(() => starts.remove(start.id)), true, 'first');
      expectEqual(await within(() => starts.remove(start.id)), false, 'second');
      expectEqual(await within(() => starts.find(start.id)), null, 'after');
    },
  },
  {
    name: "keeping a person's newest starts ends their oldest, and nobody else's",
    run: async (subject) => {
      await people(subject);
      const { starts, within } = subject;
      for (const n of [1, 2, 3, 4]) {
        await within(() => starts.create(startOf(n)));
      }
      const others = startOf(0, { userId: PERSON_B });
      await within(() => starts.create(others));
      await within(() => starts.keepNewest(PERSON_A, 2));
      const left = await within(async () => [
        await starts.find(startOf(1).id),
        await starts.find(startOf(2).id),
        await starts.find(startOf(3).id),
        await starts.find(startOf(4).id),
        await starts.find(others.id),
      ]);
      expectEqual(
        left.map((start) => start !== null),
        [false, false, true, true, true],
        'which starts remain',
      );
    },
  },
  {
    name: 'only the starts that sent a code are counted, since the time asked, for that person',
    run: async (subject) => {
      await people(subject);
      const { starts, within } = subject;
      await within(() => starts.create(startOf(1)));
      await within(() => starts.create(startOf(5)));
      await within(() =>
        starts.create(
          startOf(6, {
            factor: 'passkey',
            codeHash: null,
            passkeyChallenge: 'Y2hhbGxlbmdlLXR3bw', // gitleaks:allow (made up for the tests)
          }),
        ),
      );
      await within(() => starts.create(startOf(7, { userId: PERSON_B })));
      expectEqual(
        await within(() => starts.codeStartsSince(PERSON_A, minutes(5))),
        1,
        'codes since minute 5',
      );
      expectEqual(
        await within(() => starts.codeStartsSince(PERSON_A, minutes(0))),
        2,
        'codes since minute 0',
      );
    },
  },
  {
    name: "a person's wrong answers are kept for them alone, and start at none",
    run: async (subject) => {
      await people(subject);
      const { lockouts, within } = subject;
      expectEqual(
        await within(() => lockouts.read(PERSON_A)),
        NO_PASSWORD_ATTEMPTS,
        'nothing yet',
      );
      const counted = {
        count: 4,
        lastAttemptAt: minutes(1),
        lockedUntil: minutes(16),
      };
      await within(() => lockouts.save(PERSON_A, counted));
      expectEqual(
        await within(() => lockouts.read(PERSON_A)),
        counted,
        'saved',
      );
      expectEqual(
        await within(() => lockouts.read(PERSON_B)),
        NO_PASSWORD_ATTEMPTS,
        'another person',
      );
      await within(() => lockouts.save(PERSON_A, NO_PASSWORD_ATTEMPTS));
      expectEqual(
        await within(() => lockouts.read(PERSON_A)),
        NO_PASSWORD_ATTEMPTS,
        'cleared',
      );
    },
  },
];
