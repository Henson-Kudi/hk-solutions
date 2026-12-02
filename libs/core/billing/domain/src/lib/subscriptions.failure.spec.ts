import { BILLING_ERRORS } from './pricing';
import {
  AE_BOOK,
  CM_BOOK,
  CM_BOOK_V2,
  outcomeOf,
  valueOf,
} from './pricing.fixtures';
import {
  SUBSCRIPTION_ERRORS,
  periodEndOf,
  planAddition,
  planCancel,
  planCycleSwitch,
  planPriceMove,
  planRemoval,
  planRenewal,
  timingOf,
  type BillingPolicy,
  type Subscription,
} from './subscriptions';

/**
 * ⚑ Money path: subscriptions (ADR 0047). These tests were written before
 * the code, against the contract in subscriptions.ts. Each is marked
 * `it.failing` until the implementation PR, which turns it into `it` and
 * changes nothing else here.
 *
 * Every price and id is invented.
 */

const INVALID = SUBSCRIPTION_ERRORS.FIELD_INVALID;
const POLICY: BillingPolicy = { graceDays: 7, priceMoveNoticeDays: 30 };

/** Sales and Inventory, monthly, paid from 15 March to 15 April: 23 000 a month. */
const subscription = (overrides: Partial<Subscription> = {}): Subscription => ({
  id: 'sub-1',
  priceBookId: 'book-cm-1',
  priceBookVersion: 1,
  products: ['sales', 'inventory'],
  cycle: 'monthly',
  anchorDay: 15,
  period: {
    startsAt: '2026-03-15T08:00:00.000Z',
    endsAt: '2026-04-15T08:00:00.000Z',
  },
  pending: { removeProducts: [], cycle: null, priceBook: null },
  cancelled: false,
  ...overrides,
});

describe('when a period ends', () => {
  const endOf = (
    startsAt: string,
    cycle: 'monthly' | 'yearly',
    anchorDay: number,
    timeZone = 'UTC',
  ) => valueOf(periodEndOf({ startsAt, cycle, anchorDay, timeZone }));

  it.failing('is the same day next month, at the same time', () => {
    expect(endOf('2026-03-15T08:00:00.000Z', 'monthly', 15)).toBe(
      '2026-04-15T08:00:00.000Z',
    );
    expect(endOf('2026-12-15T23:59:59.000Z', 'monthly', 15)).toBe(
      '2027-01-15T23:59:59.000Z',
    );
  });

  it.failing(
    'uses a shorter month’s last day, and goes back to the anchor day after',
    () => {
      expect(endOf('2026-01-31T10:00:00.000Z', 'monthly', 31)).toBe(
        '2026-02-28T10:00:00.000Z',
      );
      expect(endOf('2026-02-28T10:00:00.000Z', 'monthly', 31)).toBe(
        '2026-03-31T10:00:00.000Z',
      );
      expect(endOf('2026-03-31T10:00:00.000Z', 'monthly', 31)).toBe(
        '2026-04-30T10:00:00.000Z',
      );
      expect(endOf('2028-01-31T10:00:00.000Z', 'monthly', 31)).toBe(
        '2028-02-29T10:00:00.000Z',
      );
      expect(endOf('2026-02-28T10:00:00.000Z', 'monthly', 30)).toBe(
        '2026-03-30T10:00:00.000Z',
      );
    },
  );

  it.failing('is the same date next year', () => {
    expect(endOf('2026-03-15T08:00:00.000Z', 'yearly', 15)).toBe(
      '2027-03-15T08:00:00.000Z',
    );
    expect(endOf('2028-02-29T08:00:00.000Z', 'yearly', 29)).toBe(
      '2029-02-28T08:00:00.000Z',
    );
    expect(endOf('2027-02-28T08:00:00.000Z', 'yearly', 29)).toBe(
      '2028-02-29T08:00:00.000Z',
    );
  });

  it.failing('counts days in the business’s own time zone, not in UTC', () => {
    // Half past midnight on 15 March in Douala (UTC+1) is still the 14th in
    // UTC. The period ends at half past midnight on 15 April in Douala.
    expect(
      endOf('2026-03-14T23:30:00.000Z', 'monthly', 15, 'Africa/Douala'),
    ).toBe('2026-04-14T23:30:00.000Z');
    // The same instant counted in UTC is the 14th: anchored on the 15th it
    // would end on 15 April, a day later.
    expect(endOf('2026-03-14T23:30:00.000Z', 'monthly', 15, 'UTC')).toBe(
      '2026-04-15T23:30:00.000Z',
    );
    // 01:00 on 31 January in Dubai (UTC+4) is 21:00 on the 30th in UTC.
    // Anchored on the 31st, it ends on 28 February in Dubai.
    expect(endOf('2026-01-30T21:00:00.000Z', 'monthly', 31, 'Asia/Dubai')).toBe(
      '2026-02-27T21:00:00.000Z',
    );
    // New Year's Eve at 23:30 UTC is already 1 January in Douala.
    expect(
      endOf('2026-12-31T23:30:00.000Z', 'yearly', 1, 'Africa/Douala'),
    ).toBe('2027-12-31T23:30:00.000Z');
  });

  it.failing(
    'is refused for a start, cycle, anchor day or time zone that makes no sense',
    () => {
      const refused = (
        startsAt: string,
        cycle: string,
        anchorDay: number,
        timeZone = 'UTC',
      ) =>
        outcomeOf(
          periodEndOf({
            startsAt,
            cycle: cycle as 'monthly',
            anchorDay,
            timeZone,
          }),
        );
      expect(refused('soon', 'monthly', 15)).toBe(
        `${INVALID} startsAt invalid`,
      );
      expect(refused('2026-03-15T08:00:00.000Z', 'weekly', 15)).toBe(
        `${INVALID} cycle invalid`,
      );
      for (const anchorDay of [0, 32, 1.5, Number.NaN]) {
        expect(refused('2026-03-15T08:00:00.000Z', 'monthly', anchorDay)).toBe(
          `${INVALID} anchorDay invalid`,
        );
      }
      for (const timeZone of ['Mars/Phobos', '', 'UTC+1 please']) {
        expect(
          refused('2026-03-15T08:00:00.000Z', 'monthly', 15, timeZone),
        ).toBe(`${INVALID} timeZone invalid`);
      }
    },
  );
});

describe('whether a payment renews or restarts', () => {
  const END = '2026-04-15T08:00:00.000Z';
  const timing = (
    paidAt: string,
    previousEndsAt: string | null = END,
    graceDays = 7,
  ) => valueOf(timingOf({ previousEndsAt, paidAt, graceDays }));

  it.failing('renews from the old end when paid early or on time', () => {
    expect(timing('2026-04-10T12:00:00.000Z')).toEqual({
      kind: 'renewal',
      startsAt: END,
    });
    expect(timing(END)).toEqual({ kind: 'renewal', startsAt: END });
  });

  it.failing(
    'renews from the old end when paid within the grace: the overdue days are consumed',
    () => {
      expect(timing('2026-04-20T08:00:00.000Z')).toEqual({
        kind: 'renewal',
        startsAt: END,
      });
      expect(timing('2026-04-22T07:59:59.999Z')).toEqual({
        kind: 'renewal',
        startsAt: END,
      });
    },
  );

  it.failing('restarts from the payment once the grace has passed', () => {
    expect(timing('2026-04-22T08:00:00.000Z')).toEqual({
      kind: 'restart',
      startsAt: '2026-04-22T08:00:00.000Z',
    });
    expect(timing('2026-05-25T12:30:00.000Z')).toEqual({
      kind: 'restart',
      startsAt: '2026-05-25T12:30:00.000Z',
    });
  });

  it.failing(
    'restarts when there was nothing before, and follows the grace HK sets',
    () => {
      expect(timing('2026-04-20T08:00:00.000Z', null)).toEqual({
        kind: 'restart',
        startsAt: '2026-04-20T08:00:00.000Z',
      });
      expect(timing(END, END, 0)).toEqual({ kind: 'restart', startsAt: END });
      expect(timing('2026-04-15T07:59:59.999Z', END, 0)).toEqual({
        kind: 'renewal',
        startsAt: END,
      });
      expect(timing('2026-04-28T08:00:00.000Z', END, 14)).toEqual({
        kind: 'renewal',
        startsAt: END,
      });
    },
  );

  it.failing('is refused for instants or a grace that make no sense', () => {
    const refused = (
      previousEndsAt: string | null,
      paidAt: string,
      graceDays: number,
    ) => outcomeOf(timingOf({ previousEndsAt, paidAt, graceDays }));
    expect(refused(END, 'today', 7)).toBe(`${INVALID} paidAt invalid`);
    expect(refused('last month', END, 7)).toBe(
      `${INVALID} previousEndsAt invalid`,
    );
    for (const graceDays of [-1, 1.5, Number.NaN]) {
      expect(refused(END, END, graceDays)).toBe(`${INVALID} graceDays invalid`);
    }
  });
});

describe('paying for the next period', () => {
  const renew = (
    paidAt: string,
    change: Partial<Parameters<typeof planRenewal>[0]> = {},
  ) =>
    planRenewal({
      subscription: subscription(),
      trialEndsAt: null,
      paidAt,
      held: CM_BOOK,
      current: CM_BOOK_V2,
      usage: {},
      policy: POLICY,
      timeZone: 'UTC',
      ...change,
    });

  it.failing(
    'on time, gives the next month at the price book the business is on',
    () => {
      const plan = valueOf(renew('2026-04-14T09:00:00.000Z'));
      expect(plan.timing).toEqual({
        kind: 'renewal',
        startsAt: '2026-04-15T08:00:00.000Z',
      });
      expect(plan.priceBook).toEqual({ id: 'book-cm-1', version: 1 });
      expect(plan.quote.total).toBe('23000');
      expect(plan.subscription).toEqual(
        subscription({
          period: {
            startsAt: '2026-04-15T08:00:00.000Z',
            endsAt: '2026-05-15T08:00:00.000Z',
          },
        }),
      );
    },
  );

  it.failing(
    'five days late, gives the same period: the late days are not given back',
    () => {
      const plan = valueOf(renew('2026-04-20T08:00:00.000Z'));
      expect(plan.subscription.period).toEqual({
        startsAt: '2026-04-15T08:00:00.000Z',
        endsAt: '2026-05-15T08:00:00.000Z',
      });
      expect(plan.priceBook).toEqual({ id: 'book-cm-1', version: 1 });
      expect(plan.quote.total).toBe('23000');
    },
  );

  it.failing(
    'after the grace, is a new start: from the payment, at today’s prices, on a new day of the month',
    () => {
      const plan = valueOf(renew('2026-05-25T12:30:00.000Z'));
      expect(plan.timing).toEqual({
        kind: 'restart',
        startsAt: '2026-05-25T12:30:00.000Z',
      });
      expect(plan.priceBook).toEqual({ id: 'book-cm-2', version: 2 });
      // Sales is 12 000 in the current book: 5 000 + 12 000 + 8 000.
      expect(plan.quote.total).toBe('25000');
      expect(plan.subscription).toEqual(
        subscription({
          priceBookId: 'book-cm-2',
          priceBookVersion: 2,
          anchorDay: 25,
          period: {
            startsAt: '2026-05-25T12:30:00.000Z',
            endsAt: '2026-06-25T12:30:00.000Z',
          },
        }),
      );
    },
  );

  it.failing(
    'drops the products asked to be removed, and charges without them',
    () => {
      const plan = valueOf(
        renew('2026-04-14T09:00:00.000Z', {
          subscription: subscription({
            pending: {
              removeProducts: ['inventory'],
              cycle: null,
              priceBook: null,
            },
          }),
        }),
      );
      expect(plan.quote.total).toBe('15000');
      expect(plan.subscription.products).toEqual(['sales']);
      expect(plan.subscription.pending).toEqual({
        removeProducts: [],
        cycle: null,
        priceBook: null,
      });
    },
  );

  it.failing('switches to yearly when asked: twelve months for ten', () => {
    const plan = valueOf(
      renew('2026-04-14T09:00:00.000Z', {
        subscription: subscription({
          pending: { removeProducts: [], cycle: 'yearly', priceBook: null },
        }),
      }),
    );
    expect(plan.quote).toMatchObject({
      cycle: 'yearly',
      monthsCharged: 10,
      total: '230000',
    });
    expect(plan.subscription).toMatchObject({
      cycle: 'yearly',
      period: {
        startsAt: '2026-04-15T08:00:00.000Z',
        endsAt: '2027-04-15T08:00:00.000Z',
      },
      pending: { removeProducts: [], cycle: null, priceBook: null },
    });
  });

  it.failing(
    'moves to the new price book once the move is due, and not before',
    () => {
      const move = (from: string) => ({
        removeProducts: [],
        cycle: null,
        priceBook: { id: 'book-cm-2', version: 2, from },
      });
      const due = valueOf(
        renew('2026-04-14T09:00:00.000Z', {
          subscription: subscription({
            pending: move('2026-04-15T08:00:00.000Z'),
          }),
        }),
      );
      expect(due.priceBook).toEqual({ id: 'book-cm-2', version: 2 });
      expect(due.quote.total).toBe('25000');
      expect(due.subscription).toMatchObject({
        priceBookId: 'book-cm-2',
        priceBookVersion: 2,
        pending: { priceBook: null },
      });

      const notYet = valueOf(
        renew('2026-04-14T09:00:00.000Z', {
          subscription: subscription({
            pending: move('2026-04-15T08:00:00.001Z'),
          }),
        }),
      );
      expect(notYet.priceBook).toEqual({ id: 'book-cm-1', version: 1 });
      expect(notYet.quote.total).toBe('23000');
      expect(notYet.subscription.pending.priceBook).toEqual({
        id: 'book-cm-2',
        version: 2,
        from: '2026-04-15T08:00:00.001Z',
      });
    },
  );

  it.failing('charges the extras in use', () => {
    // 2 users included, 4 in use: 2 extra at 1 500.
    expect(
      valueOf(renew('2026-04-14T09:00:00.000Z', { usage: { users: 4 } })).quote
        .total,
    ).toBe('26000');
  });

  it.failing(
    'takes its day of the month from the business’s own time zone',
    () => {
      // 00:30 on 25 May in Douala is 23:30 on the 24th in UTC.
      const plan = valueOf(
        renew('2026-05-24T23:30:00.000Z', { timeZone: 'Africa/Douala' }),
      );
      expect(plan.timing.kind).toBe('restart');
      expect(plan.subscription).toMatchObject({
        anchorDay: 25,
        period: {
          startsAt: '2026-05-24T23:30:00.000Z',
          endsAt: '2026-06-24T23:30:00.000Z',
        },
      });
      // A trial ending at 23:00 UTC on 30 March ends on the 31st in Douala.
      const afterTrial = valueOf(
        renew('2026-03-20T10:00:00.000Z', {
          subscription: subscription({ period: null, anchorDay: 1 }),
          trialEndsAt: '2026-03-30T23:00:00.000Z',
          timeZone: 'Africa/Douala',
        }),
      );
      expect(afterTrial.subscription).toMatchObject({
        anchorDay: 31,
        period: {
          startsAt: '2026-03-30T23:00:00.000Z',
          endsAt: '2026-04-29T23:00:00.000Z',
        },
      });
      expect(
        outcomeOf(
          renew('2026-04-14T09:00:00.000Z', { timeZone: 'Mars/Phobos' }),
        ),
      ).toBe(`${INVALID} timeZone invalid`);
    },
  );

  describe('for the first time, after a trial', () => {
    const trialing = subscription({ period: null, anchorDay: 1 });
    const TRIAL_END = '2026-03-30T00:00:00.000Z';

    it.failing(
      'starts when the trial ends, however early it is paid, and renews on that day of the month',
      () => {
        const plan = valueOf(
          renew('2026-03-20T10:00:00.000Z', {
            subscription: trialing,
            trialEndsAt: TRIAL_END,
          }),
        );
        expect(plan.timing).toEqual({ kind: 'renewal', startsAt: TRIAL_END });
        expect(plan.priceBook).toEqual({ id: 'book-cm-1', version: 1 });
        expect(plan.subscription).toMatchObject({
          anchorDay: 30,
          period: { startsAt: TRIAL_END, endsAt: '2026-04-30T00:00:00.000Z' },
        });
      },
    );

    it.failing(
      'starts from the payment, at today’s prices, once the trial’s grace has passed',
      () => {
        const plan = valueOf(
          renew('2026-04-20T10:00:00.000Z', {
            subscription: trialing,
            trialEndsAt: TRIAL_END,
          }),
        );
        expect(plan.timing.kind).toBe('restart');
        expect(plan.priceBook).toEqual({ id: 'book-cm-2', version: 2 });
        expect(plan.subscription).toMatchObject({
          anchorDay: 20,
          period: {
            startsAt: '2026-04-20T10:00:00.000Z',
            endsAt: '2026-05-20T10:00:00.000Z',
          },
        });
      },
    );

    it.failing('starts from the payment when there was no trial either', () => {
      const plan = valueOf(
        renew('2026-04-20T10:00:00.000Z', {
          subscription: trialing,
          trialEndsAt: null,
        }),
      );
      expect(plan.timing).toEqual({
        kind: 'restart',
        startsAt: '2026-04-20T10:00:00.000Z',
      });
    });
  });

  it.failing(
    'is refused for a cancelled subscription within its grace, and starts anew after it',
    () => {
      const cancelled = subscription({ cancelled: true });
      expect(
        outcomeOf(
          renew('2026-04-14T09:00:00.000Z', { subscription: cancelled }),
        ),
      ).toBe(SUBSCRIPTION_ERRORS.CANCELLED);
      expect(
        outcomeOf(
          renew('2026-04-20T08:00:00.000Z', { subscription: cancelled }),
        ),
      ).toBe(SUBSCRIPTION_ERRORS.CANCELLED);
      const again = valueOf(
        renew('2026-05-25T12:30:00.000Z', { subscription: cancelled }),
      );
      expect(again.timing.kind).toBe('restart');
      expect(again.subscription.cancelled).toBe(false);
    },
  );

  it.failing(
    'is refused when the books are not the right ones, or no longer offer a product',
    () => {
      expect(
        outcomeOf(renew('2026-04-14T09:00:00.000Z', { held: CM_BOOK_V2 })),
      ).toBe(SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH);
      expect(
        outcomeOf(renew('2026-04-14T09:00:00.000Z', { current: AE_BOOK })),
      ).toBe(SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH);
      const withoutInventory = {
        ...CM_BOOK_V2,
        products: { sales: CM_BOOK_V2.products.sales },
        bundles: [],
      };
      expect(
        outcomeOf(
          renew('2026-05-25T12:30:00.000Z', { current: withoutInventory }),
        ),
      ).toBe(BILLING_ERRORS.PRODUCT_NOT_OFFERED);
      expect(outcomeOf(renew('yesterday'))).toBe(`${INVALID} paidAt invalid`);
    },
  );
});

describe('adding something mid-period', () => {
  const add = (change: Partial<Parameters<typeof planAddition>[0]> = {}) =>
    planAddition({
      subscription: subscription(),
      addProducts: [],
      usageBefore: {},
      usageAfter: {},
      at: '2026-03-25T08:00:00.000Z',
      book: CM_BOOK,
      ...change,
    });

  it.failing('charges a product for the days left only', () => {
    const plan = valueOf(add({ addProducts: ['pos'] }));
    // 31 days in the period, 21 left. With POS the Retail bundle applies:
    // 27 500 a month against 23 000, so 4 500 × 21 ÷ 31 = 3 048.38.
    expect(plan).toMatchObject({
      daysInPeriod: 31,
      daysLeft: 21,
      charge: '3048',
    });
    expect(plan.before.total).toBe('23000');
    expect(plan.after.total).toBe('27500');
    expect(plan.subscription.products).toEqual(['sales', 'inventory', 'pos']);
    expect(plan.subscription.period).toEqual(subscription().period);
  });

  it.failing('does not charge the part of a day', () => {
    // An hour later, 20 whole days are left: 4 500 × 20 ÷ 31 = 2 903.22.
    expect(
      valueOf(add({ addProducts: ['pos'], at: '2026-03-25T09:00:00.000Z' })),
    ).toMatchObject({ daysLeft: 20, charge: '2903' });
  });

  it.failing('charges extras the same way, and nothing for using less', () => {
    // 3 extra users at 1 500: 4 500 × 21 ÷ 31.
    expect(
      valueOf(add({ usageBefore: { users: 2 }, usageAfter: { users: 5 } }))
        .charge,
    ).toBe('3048');
    expect(
      valueOf(add({ usageBefore: { users: 5 }, usageAfter: { users: 3 } }))
        .charge,
    ).toBe('0');
    expect(
      valueOf(add({ usageBefore: { users: 5 }, usageAfter: { users: 5 } }))
        .charge,
    ).toBe('0');
  });

  it.failing('charges the days left of a year', () => {
    const yearly = subscription({
      cycle: 'yearly',
      period: {
        startsAt: '2026-03-15T08:00:00.000Z',
        endsAt: '2027-03-15T08:00:00.000Z',
      },
    });
    // Purchases is 6 000 a month, 60 000 a year; 183 of 365 days left.
    expect(
      valueOf(
        add({
          subscription: yearly,
          addProducts: ['purchases'],
          at: '2026-09-13T08:00:00.000Z',
        }),
      ),
    ).toMatchObject({
      daysInPeriod: 365,
      daysLeft: 183,
      charge: '30082',
    });
  });

  it.failing(
    'charges nothing during a trial, or once the period has ended: it is on the next invoice',
    () => {
      const trial = valueOf(
        add({
          subscription: subscription({ period: null }),
          addProducts: ['pos'],
          usageAfter: { users: 9 },
        }),
      );
      expect(trial).toMatchObject({
        charge: '0',
        daysLeft: 0,
        daysInPeriod: 0,
      });
      expect(trial.subscription.products).toEqual([
        'sales',
        'inventory',
        'pos',
      ]);
      expect(
        valueOf(add({ addProducts: ['pos'], at: '2026-04-16T08:00:00.000Z' })),
      ).toMatchObject({ charge: '0', daysLeft: 0 });
    },
  );

  it.failing('keeps a product that was to be removed, at no charge', () => {
    const leaving = subscription({
      pending: { removeProducts: ['inventory'], cycle: null, priceBook: null },
    });
    const plan = valueOf(
      add({ subscription: leaving, addProducts: ['inventory'] }),
    );
    expect(plan.charge).toBe('0');
    expect(plan.subscription.pending.removeProducts).toEqual([]);
    expect(plan.subscription.products).toEqual(['sales', 'inventory']);
  });

  it.failing(
    'is refused for a product already had, not offered, or missing what it needs',
    () => {
      expect(outcomeOf(add({ addProducts: ['sales'] }))).toBe(
        SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
      );
      expect(outcomeOf(add({ addProducts: ['crm'] }))).toBe(
        BILLING_ERRORS.PRODUCT_NOT_OFFERED,
      );
      expect(
        outcomeOf(
          add({
            subscription: subscription({ products: ['sales'] }),
            addProducts: ['pos'],
          }),
        ),
      ).toBe(BILLING_ERRORS.REQUIREMENT_MISSING);
    },
  );

  it.failing(
    'is refused for a cancelled subscription, another price book, or a time that is not one',
    () => {
      expect(
        outcomeOf(
          add({
            subscription: subscription({ cancelled: true }),
            addProducts: ['pos'],
          }),
        ),
      ).toBe(SUBSCRIPTION_ERRORS.CANCELLED);
      expect(outcomeOf(add({ addProducts: ['pos'], book: CM_BOOK_V2 }))).toBe(
        SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      );
      expect(outcomeOf(add({ addProducts: ['pos'], at: 'now' }))).toBe(
        `${INVALID} at invalid`,
      );
    },
  );
});

describe('dropping a product', () => {
  const remove = (
    removeProducts: Subscription['products'],
    from = subscription(),
  ) => planRemoval({ subscription: from, removeProducts });

  it.failing(
    'keeps it until the period ends, and marks it not to be renewed',
    () => {
      const after = valueOf(remove(['inventory']));
      expect(after.products).toEqual(['sales', 'inventory']);
      expect(after.period).toEqual(subscription().period);
      expect(after.pending.removeProducts).toEqual(['inventory']);
    },
  );

  it.failing('is refused while a product that stays needs it', () => {
    expect(outcomeOf(remove(['sales']))).toBe(
      SUBSCRIPTION_ERRORS.PRODUCT_REQUIRED,
    );
    expect(
      valueOf(remove(['sales', 'inventory'])).pending.removeProducts,
    ).toEqual(['sales', 'inventory']);
    // Inventory needs Sales or Purchases: with Purchases, Sales may go.
    const withPurchases = subscription({
      products: ['sales', 'purchases', 'inventory'],
    });
    expect(
      valueOf(remove(['sales'], withPurchases)).pending.removeProducts,
    ).toEqual(['sales']);
  });

  it.failing(
    'is refused for a product not had, already leaving, or none at all',
    () => {
      expect(outcomeOf(remove(['pos']))).toBe(
        SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
      );
      const leaving = subscription({
        pending: {
          removeProducts: ['inventory'],
          cycle: null,
          priceBook: null,
        },
      });
      expect(outcomeOf(remove(['inventory'], leaving))).toBe(
        SUBSCRIPTION_ERRORS.PRODUCT_CONFLICT,
      );
      expect(outcomeOf(remove([]))).toBe(`${INVALID} removeProducts required`);
    },
  );
});

describe('switching cycle', () => {
  it.failing(
    'takes effect at the next renewal, and choosing the present cycle undoes it',
    () => {
      const switched = valueOf(
        planCycleSwitch({ subscription: subscription(), cycle: 'yearly' }),
      );
      expect(switched.cycle).toBe('monthly');
      expect(switched.pending.cycle).toBe('yearly');
      expect(
        valueOf(planCycleSwitch({ subscription: switched, cycle: 'monthly' }))
          .pending.cycle,
      ).toBeNull();
      expect(
        outcomeOf(
          planCycleSwitch({
            subscription: subscription(),
            cycle: 'weekly' as 'monthly',
          }),
        ),
      ).toBe(`${INVALID} cycle invalid`);
    },
  );
});

describe('HK moving a subscription to a new price book', () => {
  const move = (change: Partial<Parameters<typeof planPriceMove>[0]> = {}) =>
    planPriceMove({
      subscription: subscription(),
      held: CM_BOOK,
      to: CM_BOOK_V2,
      from: '2026-05-01T00:00:00.000Z',
      now: '2026-03-20T00:00:00.000Z',
      policy: POLICY,
      ...change,
    });

  it.failing(
    'is set for a date at least the notice away, and leaves today’s price alone',
    () => {
      const after = valueOf(move());
      expect(after.pending.priceBook).toEqual({
        id: 'book-cm-2',
        version: 2,
        from: '2026-05-01T00:00:00.000Z',
      });
      expect(after).toMatchObject({
        priceBookId: 'book-cm-1',
        priceBookVersion: 1,
      });
      // Exactly 30 days away is enough.
      expect(
        valueOf(move({ from: '2026-04-19T00:00:00.000Z' })).pending.priceBook
          ?.from,
      ).toBe('2026-04-19T00:00:00.000Z');
    },
  );

  it.failing('is refused with less notice than HK owes', () => {
    expect(outcomeOf(move({ from: '2026-04-18T23:59:59.999Z' }))).toBe(
      SUBSCRIPTION_ERRORS.NOTICE_TOO_SHORT,
    );
    expect(outcomeOf(move({ from: '2026-03-01T00:00:00.000Z' }))).toBe(
      SUBSCRIPTION_ERRORS.NOTICE_TOO_SHORT,
    );
  });

  it.failing(
    'is refused to a book that is not a later version of the same country and currency',
    () => {
      expect(outcomeOf(move({ to: CM_BOOK }))).toBe(
        SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      );
      expect(outcomeOf(move({ to: AE_BOOK }))).toBe(
        SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      );
      expect(outcomeOf(move({ held: CM_BOOK_V2 }))).toBe(
        SUBSCRIPTION_ERRORS.PRICE_BOOK_MISMATCH,
      );
    },
  );

  it.failing(
    'accepts a book negotiated for the tenant whatever its version, and a later move replaces an earlier one',
    () => {
      const negotiated = {
        ...CM_BOOK,
        id: 'book-cm-tenant',
        tenantId: 'tenant-1',
      };
      const first = valueOf(move({ to: negotiated }));
      expect(first.pending.priceBook).toEqual({
        id: 'book-cm-tenant',
        version: 1,
        from: '2026-05-01T00:00:00.000Z',
      });
      expect(
        valueOf(move({ subscription: first, from: '2026-06-01T00:00:00.000Z' }))
          .pending.priceBook,
      ).toEqual({
        id: 'book-cm-2',
        version: 2,
        from: '2026-06-01T00:00:00.000Z',
      });
    },
  );
});

describe('cancelling', () => {
  it.failing(
    'keeps everything until the period ends, and can be undone',
    () => {
      const cancelled = valueOf(planCancel({ subscription: subscription() }));
      expect(cancelled).toEqual(subscription({ cancelled: true }));
      expect(valueOf(planCancel({ subscription: cancelled }))).toEqual(
        cancelled,
      );
      expect(
        valueOf(planCancel({ subscription: cancelled, resume: true })),
      ).toEqual(subscription());
    },
  );
});
