import {
  Money,
  daysInMonth,
  localDateParts,
  toLocalDate,
} from '@hk/platform/universal';
import fc from 'fast-check';
import { CM_BOOK, valueOf } from './pricing.fixtures';
import {
  periodEndOf,
  planAddition,
  timingOf,
  type Subscription,
} from './subscriptions';

/**
 * ⚑ Money path: rules that hold for EVERY date and usage (ADR 0047),
 * checked on generated cases. Written before the code; each is
 * `it.failing` until the implementation PR turns it into `it` and changes
 * nothing else here.
 */

const RUNS = { numRuns: 300 };
const DAY = 86_400_000;

/** An instant between 2024 and 2035, to the millisecond. */
const instants = fc
  .integer({ min: Date.UTC(2024, 0, 1), max: Date.UTC(2035, 0, 1) })
  .map((time) => new Date(time).toISOString());

const ZONES = fc.constantFrom('UTC', 'Africa/Douala', 'Asia/Dubai');

/** The date of an instant in a time zone. */
const dateIn = (instant: string, timeZone: string) =>
  localDateParts(toLocalDate(new Date(instant), timeZone));

describe('every period', () => {
  it.failing(
    'ends on its anchor day, or the month’s last, in the business’s time zone, a whole number of days later',
    () => {
      fc.assert(
        fc.property(
          instants,
          fc.integer({ min: 1, max: 31 }),
          fc.constantFrom('monthly' as const, 'yearly' as const),
          ZONES,
          (startsAt, anchorDay, cycle, timeZone) => {
            const endsAt = valueOf(
              periodEndOf({ startsAt, cycle, anchorDay, timeZone }),
            );
            const start = dateIn(startsAt, timeZone);
            const end = dateIn(endsAt, timeZone);
            expect((end.year - start.year) * 12 + end.month - start.month).toBe(
              cycle === 'monthly' ? 1 : 12,
            );
            expect(end.day).toBe(
              Math.min(anchorDay, daysInMonth(end.year, end.month)),
            );
            const elapsed =
              new Date(endsAt).getTime() - new Date(startsAt).getTime();
            expect(elapsed % DAY).toBe(0);
            expect(elapsed).toBeGreaterThan(0);
          },
        ),
        RUNS,
      );
    },
  );

  it.failing(
    'makes twelve months the same as one year, whatever the day and the time zone',
    () => {
      fc.assert(
        fc.property(instants, ZONES, (startsAt, timeZone) => {
          const anchorDay = dateIn(startsAt, timeZone).day;
          let end = startsAt;
          for (let month = 0; month < 12; month += 1) {
            const next = valueOf(
              periodEndOf({
                startsAt: end,
                cycle: 'monthly',
                anchorDay,
                timeZone,
              }),
            );
            expect(new Date(next).getTime()).toBeGreaterThan(
              new Date(end).getTime(),
            );
            end = next;
          }
          expect(end).toBe(
            valueOf(
              periodEndOf({ startsAt, cycle: 'yearly', anchorDay, timeZone }),
            ),
          );
        }),
        RUNS,
      );
    },
  );
});

describe('every payment', () => {
  it.failing(
    'renews from the old end before the grace is over, and restarts from the payment after',
    () => {
      fc.assert(
        fc.property(
          instants,
          fc.integer({ min: -60 * DAY, max: 60 * DAY }),
          fc.integer({ min: 0, max: 30 }),
          (previousEndsAt, offset, graceDays) => {
            const paidAt = new Date(
              new Date(previousEndsAt).getTime() + offset,
            ).toISOString();
            const timing = valueOf(
              timingOf({ previousEndsAt, paidAt, graceDays }),
            );
            if (offset < graceDays * DAY) {
              expect(timing).toEqual({
                kind: 'renewal',
                startsAt: previousEndsAt,
              });
            } else {
              expect(timing).toEqual({ kind: 'restart', startsAt: paidAt });
            }
          },
        ),
        RUNS,
      );
    },
  );
});

describe('every addition', () => {
  const PERIOD = {
    startsAt: '2026-03-15T08:00:00.000Z',
    endsAt: '2026-04-15T08:00:00.000Z',
  };
  const subscription: Subscription = {
    id: 'sub-1',
    priceBookId: CM_BOOK.id,
    priceBookVersion: CM_BOOK.version,
    products: ['sales', 'inventory'],
    cycle: 'monthly',
    anchorDay: 15,
    period: PERIOD,
    pending: { removeProducts: [], cycle: null, priceBook: null },
    cancelled: false,
  };
  const xaf = (amount: string): Money => Money.of(amount, 'XAF');

  const additions = fc.record({
    // From the period's start to its end, to the millisecond.
    elapsed: fc.integer({ min: 0, max: 31 * DAY - 1 }),
    usersBefore: fc.integer({ min: 0, max: 40 }),
    usersAfter: fc.integer({ min: 0, max: 40 }),
    withPos: fc.boolean(),
  });

  const planAt = (
    elapsed: number,
    drawn: { usersBefore: number; usersAfter: number; withPos: boolean },
  ) =>
    valueOf(
      planAddition({
        subscription,
        addProducts: drawn.withPos ? ['pos'] : [],
        usageBefore: { users: drawn.usersBefore },
        usageAfter: { users: drawn.usersAfter },
        at: new Date(
          new Date(PERIOD.startsAt).getTime() + elapsed,
        ).toISOString(),
        book: CM_BOOK,
      }),
    );

  it.failing(
    'costs between nothing and the whole difference, in whole francs, and never refunds',
    () => {
      fc.assert(
        fc.property(additions, (drawn) => {
          const plan = planAt(drawn.elapsed, drawn);
          const charge = xaf(plan.charge);
          const difference = xaf(plan.after.total).minus(
            xaf(plan.before.total),
          );
          expect(charge.isNegative()).toBe(false);
          expect(charge.isInMinorUnits()).toBe(true);
          if (difference.isPositive()) {
            expect(charge.compare(difference)).toBeLessThanOrEqual(0);
          } else {
            expect(charge.isZero()).toBe(true);
          }
          expect(plan.daysInPeriod).toBe(31);
          expect(plan.daysLeft).toBe(
            Math.floor((31 * DAY - drawn.elapsed) / DAY),
          );
        }),
        RUNS,
      );
    },
  );

  it.failing('never costs more for being added later', () => {
    fc.assert(
      fc.property(
        additions,
        fc.integer({ min: 0, max: 31 * DAY - 1 }),
        (drawn, other) => {
          const [sooner, later] =
            drawn.elapsed <= other
              ? [drawn.elapsed, other]
              : [other, drawn.elapsed];
          expect(
            xaf(planAt(later, drawn).charge).compare(
              xaf(planAt(sooner, drawn).charge),
            ),
          ).toBeLessThanOrEqual(0);
        },
      ),
      RUNS,
    );
  });
});
