import type { IdentifierChange } from '@hk/core/identity/domain';
import { expectEqual, type ConformanceCase } from '@hk/platform/test-kit';
import type { IdentifierChangeRepository } from './ports';

/**
 * What every storage of phone number and email changes must do (ADR
 * 0092). Each adapter's test file runs these against itself; every case
 * starts with empty storage. Every id, hash, phone number and email here is
 * invented.
 */
export interface IdentifierChangeSubject {
  changes: IdentifierChangeRepository;
  within: <T>(action: () => Promise<T>) => Promise<T>;
  ensureUser: (userId: string) => Promise<void>;
}

type IdentifierChangeCase = ConformanceCase<IdentifierChangeSubject>;

const PERSON = '018f0000-0000-7000-8000-00000000c0c1';
const OTHER = '018f0000-0000-7000-8000-00000000c0c2';
const T0 = '2026-12-12T10:00:00.123Z';
const SETTLES = '2026-12-19T10:00:00.123Z';
const BEFORE_SETTLED = '2026-12-19T10:00:00.122Z';
const OLD_PHONE = { kind: 'phone', value: '+237600000601' } as const;
const NEW_PHONE = { kind: 'phone', value: '+237600000602' } as const;

const changeOf = (
  n: number,
  overrides: Partial<IdentifierChange> = {},
): IdentifierChange => ({
  id: `018f0000-0000-7000-8000-0000000f0f0${n}`,
  userId: PERSON,
  kind: 'phone',
  oldValue: OLD_PHONE.value,
  newValue: NEW_PHONE.value,
  cancelTokenHash: `change-hash-${n}`,
  status: 'made',
  madeAt: T0,
  settlesAt: SETTLES,
  cancelledAt: null,
  ...overrides,
});

export const identifierChangeConformance: readonly IdentifierChangeCase[] = [
  {
    name: 'a change is found for its person and kind, by what it put in place, by what it replaced, and by its cancel hash, exactly',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { changes, within } = subject;
      const change = changeOf(1);
      await within(() => changes.create(change));
      expectEqual(
        await within(() => changes.findUnsettledFor(PERSON, 'phone', T0)),
        change,
        'for the person and kind',
      );
      expectEqual(
        await within(() => changes.findUnsettledTo(NEW_PHONE, T0)),
        change,
        'by what it put in place',
      );
      expectEqual(
        await within(() => changes.findUnsettledFrom(OLD_PHONE, T0)),
        change,
        'by what it replaced',
      );
      expectEqual(
        await within(() => changes.findByCancelTokenHash('change-hash-1')),
        change,
        'by its cancel hash',
      );
    },
  },
  {
    name: 'an addition, with nothing replaced, is stored as such and holds nothing',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { changes, within } = subject;
      const added = changeOf(1, {
        kind: 'email',
        oldValue: null,
        newValue: 'someone@example.test',
      });
      await within(() => changes.create(added));
      expectEqual(
        await within(() => changes.findUnsettledFor(PERSON, 'email', T0)),
        added,
        'for the person',
      );
      expectEqual(
        await within(() =>
          changes.findUnsettledTo(
            { kind: 'email', value: 'someone@example.test' },
            T0,
          ),
        ),
        added,
        'by what it added',
      );
    },
  },
  {
    name: 'nothing is found for another person, another kind, another value, or the other side of the change',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      await subject.ensureUser(OTHER);
      const { changes, within } = subject;
      await within(() => changes.create(changeOf(1)));
      expectEqual(
        await within(() => changes.findUnsettledFor(OTHER, 'phone', T0)),
        null,
        'another person',
      );
      expectEqual(
        await within(() => changes.findUnsettledFor(PERSON, 'email', T0)),
        null,
        'another kind',
      );
      expectEqual(
        await within(() =>
          changes.findUnsettledTo(
            { kind: 'phone', value: '+237600000699' },
            T0,
          ),
        ),
        null,
        'another value',
      );
      expectEqual(
        await within(() => changes.findUnsettledTo(OLD_PHONE, T0)),
        null,
        'what it replaced is not what it put in place',
      );
      expectEqual(
        await within(() => changes.findUnsettledFrom(NEW_PHONE, T0)),
        null,
        'what it put in place is not what it replaced',
      );
      expectEqual(
        await within(() =>
          changes.findUnsettledTo(
            { kind: 'email', value: NEW_PHONE.value },
            T0,
          ),
        ),
        null,
        'the same text as another kind',
      );
    },
  },
  {
    name: 'a change binds until the instant it settles, and is not found from then on',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { changes, within } = subject;
      await within(() => changes.create(changeOf(1)));
      expectEqual(
        (
          await within(() =>
            changes.findUnsettledFor(PERSON, 'phone', BEFORE_SETTLED),
          )
        )?.id,
        changeOf(1).id,
        'a millisecond before',
      );
      expectEqual(
        await within(() => changes.findUnsettledFor(PERSON, 'phone', SETTLES)),
        null,
        'for the person, once settled',
      );
      expectEqual(
        await within(() => changes.findUnsettledTo(NEW_PHONE, SETTLES)),
        null,
        'by what it put in place, once settled',
      );
      expectEqual(
        await within(() => changes.findUnsettledFrom(OLD_PHONE, SETTLES)),
        null,
        'by what it replaced, once settled',
      );
      expectEqual(
        (await within(() => changes.findByCancelTokenHash('change-hash-1')))
          ?.status,
        'made',
        'its cancel hash still finds it, to say it settled',
      );
    },
  },
  {
    name: 'a cancelled change is cancelled once, binds no more, and is still found by its cancel hash',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { changes, within } = subject;
      await within(() => changes.create(changeOf(1)));
      const at = '2026-12-13T10:00:00.123Z';
      expectEqual(
        await within(() => changes.cancel(changeOf(1).id, at)),
        true,
        'cancelled',
      );
      expectEqual(
        await within(() => changes.cancel(changeOf(1).id, T0)),
        false,
        'not twice',
      );
      expectEqual(
        await within(() => changes.findByCancelTokenHash('change-hash-1')),
        changeOf(1, { status: 'cancelled', cancelledAt: at }),
        'found as cancelled, at the first cancel',
      );
      expectEqual(
        await within(() => changes.findUnsettledFor(PERSON, 'phone', at)),
        null,
        'for the person',
      );
      expectEqual(
        await within(() => changes.findUnsettledFrom(OLD_PHONE, at)),
        null,
        'holds nothing',
      );
      expectEqual(
        await within(() =>
          changes.cancel('018f0000-0000-7000-8000-0000000f0f99', at),
        ),
        false,
        'an unknown one',
      );
    },
  },
  {
    name: 'of two unsettled changes, the newest is the one found',
    run: async (subject) => {
      await subject.ensureUser(PERSON);
      const { changes, within } = subject;
      const older = changeOf(1);
      const newer = changeOf(2, {
        oldValue: NEW_PHONE.value,
        newValue: '+237600000603',
        madeAt: '2026-12-12T11:00:00.123Z',
        settlesAt: '2026-12-19T11:00:00.123Z',
      });
      await within(() => changes.create(older));
      await within(() => changes.create(newer));
      expectEqual(
        (
          await within(() =>
            changes.findUnsettledFor(PERSON, 'phone', '2026-12-12T12:00:00Z'),
          )
        )?.id,
        newer.id,
        'the newest',
      );
    },
  },
];
