import { CM_BOOK, CM_BOOK_V2 } from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { BILLING_STAFF_PERMISSIONS, createBilling } from './billing';
import { createChanges } from './changes';
import { createCharging, type RenewalOutcome } from './charging';
import {
  chargeStatusGuardConformance,
  renewalNotesConformance,
} from './conformance';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBillingPolicy,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingClaims,
} from './in-memory';
import type { Actor, BusinessScope, StaffActor } from './ports';

/**
 * ⚑ Money path: HK's renewals scheduler (ADR 0077). These tests were
 * written before the code, against the contract in charging.ts and
 * ports.ts, and merged marked `it.failing`. The implementation PR turns
 * each into `it` and changes nothing else here.
 *
 * The business is in Douala (UTC+1). It starts on 15 March at 09:00 UTC
 * with a 30-day trial, which ends on 14 April at 09:00 UTC. Sales and
 * Inventory cost 23 000 francs a month. Paid on 20 March, its first period
 * runs from 14 April to 14 May; its renewal is issued 7 days before the
 * end, on 7 May at 09:00, and its grace ends on 21 May at 09:00. The
 * scheduler expires a charge 48 hours after its expiry. Every price, id
 * and name is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const OTHER: BusinessScope = {
  tenantId: id(0xf002),
  businessId: id(0xb002),
};
const START = '2026-03-15T09:00:00.000Z';
const PAID_ON = '2026-03-20T10:00:00.000Z';
const TRIAL_END = '2026-04-14T09:00:00.000Z';
const ISSUE_AT = '2026-05-07T09:00:00.000Z';
const PERIOD_END = '2026-05-14T09:00:00.000Z';
const GRACE_END = '2026-05-21T09:00:00.000Z';
/** The scheduler waits 48 hours past a charge's expiry before it expires it. */
const EXPIRE_AT = '2026-05-23T09:00:00.000Z';
const NEXT_ISSUE_AT = '2026-06-07T09:00:00.000Z';
const NEXT_PERIOD_END = '2026-06-14T09:00:00.000Z';
const HOUR = 3_600_000;

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const pricing: StaffActor = {
  staffId: id(0x5a1),
  permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
};

const later = (instant: string, ms: number): string =>
  new Date(new Date(instant).getTime() + ms).toISOString();

/** A business on trial, with nothing charged yet. */
const world = async () => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock(START);
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const policy = createFixedBillingPolicy();
  const trials = createFakeTrialStarter(clock);
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: CM_BOOK.country,
        timeZone: 'Africa/Douala',
      },
    },
    { [CM_BOOK.country]: ['XAF'] },
  );
  const billing = createBilling({
    ...store,
    profiles,
    usage,
    trials,
    clock,
    newId: sequentialIds(0x9),
  });
  const charging = createCharging({
    ...store,
    claims,
    profiles,
    usage,
    policy,
    clock,
    newId: sequentialIds(0xc),
  });
  const changes = createChanges({
    ...store,
    claims,
    usage,
    trials,
    policy,
    charging,
    clock,
    newId: sequentialIds(0xd),
  });
  await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: ['sales', 'inventory'],
    cycle: 'monthly',
  });

  const pay = (
    chargeId: string,
    amount: string,
    receivedAt: string,
    paymentId: string,
  ) =>
    charging.confirmPayment({
      scope: SHOP,
      chargeId,
      paymentId,
      amount,
      currency: 'XAF',
      receivedAt,
    });
  const account = () => charging.getAccount({ scope: SHOP, actor: owner });

  /** One pass of the scheduler, as core's worker runs it: each business due now, with a lease of an hour. */
  const look = async (): Promise<RenewalOutcome[]> => {
    const now = clock.now();
    const taken = await store.renewals.claimDue(now, 100, later(now, HOUR));
    const outcomes: RenewalOutcome[] = [];
    for (const note of taken) {
      outcomes.push(await charging.renewDue({ note }));
    }
    return outcomes;
  };

  /** The businesses noted as due now; their notes are then removed, as a look that found nothing would. */
  const takeNoted = async (): Promise<BusinessScope[]> => {
    const taken = await store.renewals.claimDue(
      clock.now(),
      100,
      later(clock.now(), HOUR),
    );
    for (const note of taken) {
      const scope = { tenantId: note.tenantId, businessId: note.businessId };
      await store.unitOfWork.tenant(scope, () =>
        store.renewals.reschedule(note, null),
      );
    }
    return taken.map((note) => ({
      tenantId: note.tenantId,
      businessId: note.businessId,
    }));
  };

  return {
    store,
    clock,
    claims,
    billing,
    charging,
    changes,
    pay,
    account,
    look,
    takeNoted,
  };
};

/**
 * The business pays its first period on 20 March. With `credit`, a payment
 * of the wrong amount came first, and the business keeps it as credit.
 */
const paid = async (credit?: string) => {
  const made = await world();
  made.clock.set(PAID_ON);
  const first = await made.charging.issuePeriodCharge({ scope: SHOP });
  if (credit) await made.pay(first.charge.id, credit, PAID_ON, 'pay-0');
  await made.pay(first.charge.id, '23000', PAID_ON, 'pay-1');
  return made;
};

/** What a look did, in a line each. */
const summary = (outcome: RenewalOutcome | undefined) =>
  outcome && {
    expired: outcome.expired.map(
      ({ charge }) => `${charge.kind} ${charge.status}`,
    ),
    issued: outcome.issued
      ? `${outcome.issued.charge.kind} ${outcome.issued.charge.status} due ${outcome.issued.charge.due}`
      : null,
    nextDueAt: outcome.nextDueAt,
    rescheduled: outcome.rescheduled,
  };

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of renewalNotesConformance) {
    it(testCase.name, () => {
      const store = createInMemoryBillingStore();
      return testCase.run({
        notes: store.renewals,
        scopeA: SHOP,
        scopeB: OTHER,
        within: (scope, action) => store.unitOfWork.tenant(scope, action),
      });
    });
  }
  for (const testCase of chargeStatusGuardConformance) {
    it.failing(testCase.name, () => testCase.run(createInMemoryBillingStore()));
  }
});

describe('the business is noted for the scheduler', () => {
  it.failing(
    'when its subscription starts, and when a charge is issued or a payment confirmed',
    async () => {
      const made = await world();
      expect(await made.takeNoted()).toEqual([SHOP]);

      made.clock.set(PAID_ON);
      const first = await made.charging.issuePeriodCharge({ scope: SHOP });
      expect(await made.takeNoted()).toEqual([SHOP]);

      // Credited, as the wrong amount.
      await made.pay(first.charge.id, '5000', PAID_ON, 'pay-0');
      expect(await made.takeNoted()).toEqual([SHOP]);

      await made.pay(first.charge.id, '23000', PAID_ON, 'pay-1');
      expect(await made.takeNoted()).toEqual([SHOP]);
    },
  );

  it.failing('when the owner or HK changes the subscription', async () => {
    const made = await paid();
    await made.takeNoted();
    made.clock.set('2026-04-20T09:00:00.000Z');
    await made.billing.publishPriceBook({ staff: pricing, book: CM_BOOK_V2 });

    await made.changes.addProducts({
      scope: SHOP,
      actor: owner,
      products: ['purchases'],
    });
    expect(await made.takeNoted()).toEqual([SHOP]);

    await made.changes.removeProducts({
      scope: SHOP,
      actor: owner,
      products: ['inventory'],
    });
    expect(await made.takeNoted()).toEqual([SHOP]);

    await made.changes.switchCycle({
      scope: SHOP,
      actor: owner,
      cycle: 'yearly',
    });
    expect(await made.takeNoted()).toEqual([SHOP]);

    await made.changes.movePrices({
      staff: pricing,
      scope: SHOP,
      priceBookId: CM_BOOK_V2.id,
      from: '2026-06-01T00:00:00.000Z',
    });
    expect(await made.takeNoted()).toEqual([SHOP]);

    await made.changes.cancelSubscription({ scope: SHOP, actor: owner });
    expect(await made.takeNoted()).toEqual([SHOP]);

    await made.changes.resumeSubscription({ scope: SHOP, actor: owner });
    expect(await made.takeNoted()).toEqual([SHOP]);
  });

  it.failing('not by a change that was undone', async () => {
    const made = await world();
    made.clock.set(PAID_ON);
    const first = await made.charging.issuePeriodCharge({ scope: SHOP });
    await made.takeNoted();

    made.claims.failNext();
    expect(
      await errorOf(() => made.pay(first.charge.id, '23000', PAID_ON, 'pay-1')),
    ).toBe('TEST_CLAIMS_FAILED');
    expect(await made.takeNoted()).toEqual([]);

    // Sent again, it is confirmed, and noted.
    await made.pay(first.charge.id, '23000', PAID_ON, 'pay-1');
    expect(await made.takeNoted()).toEqual([SHOP]);
  });
});

describe('a paid period', () => {
  it.failing(
    'is renewed when its lead days begin, and not before',
    async () => {
      const made = await paid();
      expect((await made.look()).map(summary)).toEqual([
        { expired: [], issued: null, nextDueAt: ISSUE_AT, rescheduled: true },
      ]);

      made.clock.set('2026-05-07T08:59:59.999Z');
      expect(await made.look()).toEqual([]);
      expect((await made.account()).openCharge).toBeNull();

      made.clock.set(ISSUE_AT);
      const [renewal] = await made.look();
      expect(summary(renewal)).toEqual({
        expired: [],
        issued: 'renewal OPEN due 23000',
        nextDueAt: EXPIRE_AT,
        rescheduled: true,
      });
      expect(renewal?.issued?.charge).toEqual({
        id: expect.any(String),
        kind: 'renewal',
        currency: 'XAF',
        amount: '23000',
        creditApplied: '0',
        due: '23000',
        status: 'OPEN',
        // Until core/payments charges saved cards (plan row 7.1).
        collection: 'manual',
        issuedAt: ISSUE_AT,
        expiresAt: GRACE_END,
        paidAt: null,
      });
      expect((await made.account()).openCharge).toEqual(renewal?.issued);
    },
  );

  it.failing(
    'is renewed once: looked at again, the charge that is open is kept',
    async () => {
      const made = await paid();
      await made.look();
      made.clock.set(ISSUE_AT);
      const [renewal] = await made.look();

      made.clock.set('2026-05-08T09:00:00.000Z');
      expect(await made.look()).toEqual([]);
      // A note out of date, looked at anyway: nothing more is issued, and it is not saved.
      const stale = { ...SHOP, dueAt: ISSUE_AT, revision: 0 };
      expect(summary(await made.charging.renewDue({ note: stale }))).toEqual({
        expired: [],
        issued: null,
        nextDueAt: EXPIRE_AT,
        rescheduled: false,
      });
      const open = (await made.account()).charges.filter(
        ({ charge }) => charge.status === 'OPEN',
      );
      expect(open).toEqual([renewal?.issued]);
    },
  );

  it.failing(
    'paid by the owner, is next looked at when the new period’s lead days begin',
    async () => {
      const made = await paid();
      await made.look();
      made.clock.set(ISSUE_AT);
      const [renewal] = await made.look();
      if (!renewal?.issued) throw new Error('no renewal was issued');

      made.clock.set('2026-05-10T09:00:00.000Z');
      await made.pay(
        renewal.issued.charge.id,
        '23000',
        '2026-05-10T09:00:00.000Z',
        'pay-2',
      );
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: [],
          issued: null,
          nextDueAt: NEXT_ISSUE_AT,
          rescheduled: true,
        },
      ]);
      expect((await made.account()).subscription?.subscription.period).toEqual({
        startsAt: PERIOD_END,
        endsAt: NEXT_PERIOD_END,
      });
    },
  );

  it.failing(
    'covered by credit, is paid at once, and gives the next period',
    async () => {
      const made = await paid('30000');
      await made.look();
      made.clock.set(ISSUE_AT);
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: [],
          issued: 'renewal PAID due 0',
          nextDueAt: NEXT_ISSUE_AT,
          rescheduled: true,
        },
      ]);
      const account = await made.account();
      expect(account.subscription?.subscription.period).toEqual({
        startsAt: PERIOD_END,
        endsAt: NEXT_PERIOD_END,
      });
      expect(account.credit).toEqual({ XAF: '7000' });
      expect(made.claims.written.at(-1)?.items[0]).toMatchObject({
        product: 'core',
        startsAt: PERIOD_END,
        endsAt: NEXT_PERIOD_END,
      });
    },
  );

  it.failing(
    'left unpaid, is expired 48 hours after its grace ends, gives back its credit, and nothing more is issued',
    async () => {
      const made = await paid('5000');
      await made.look();
      made.clock.set(ISSUE_AT);
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: [],
          issued: 'renewal OPEN due 18000',
          nextDueAt: EXPIRE_AT,
          rescheduled: true,
        },
      ]);
      expect((await made.account()).credit).toEqual({});

      made.clock.set(GRACE_END);
      expect(await made.look()).toEqual([]);
      made.clock.set(EXPIRE_AT);
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: ['renewal EXPIRED'],
          issued: null,
          nextDueAt: null,
          rescheduled: true,
        },
      ]);
      expect((await made.account()).credit).toEqual({ XAF: '5000' });

      // A restart is the owner's to ask for.
      made.clock.set('2026-07-01T09:00:00.000Z');
      expect(await made.look()).toEqual([]);
      expect((await made.account()).openCharge).toBeNull();
    },
  );

  it.failing(
    'paid in time, and confirmed after the charge’s expiry but within the margin, is still renewed',
    async () => {
      const made = await paid();
      await made.look();
      made.clock.set(ISSUE_AT);
      const [renewal] = await made.look();
      if (!renewal?.issued) throw new Error('no renewal was issued');

      made.clock.set('2026-05-22T09:00:00.000Z');
      expect(await made.look()).toEqual([]);
      const confirmed = await made.pay(
        renewal.issued.charge.id,
        '23000',
        '2026-05-21T08:00:00.000Z',
        'pay-2',
      );
      expect(confirmed.record.outcome).toBe('paid');
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: [],
          issued: null,
          nextDueAt: NEXT_ISSUE_AT,
          rescheduled: true,
        },
      ]);
      expect((await made.account()).subscription?.subscription.period).toEqual({
        startsAt: PERIOD_END,
        endsAt: NEXT_PERIOD_END,
      });
    },
  );
});

describe('what the scheduler leaves to the owner', () => {
  it.failing('a cancelled subscription is not renewed', async () => {
    const made = await paid();
    await made.look();
    made.clock.set('2026-05-01T09:00:00.000Z');
    await made.changes.cancelSubscription({ scope: SHOP, actor: owner });
    expect((await made.look()).map(summary)).toEqual([
      { expired: [], issued: null, nextDueAt: null, rescheduled: true },
    ]);

    made.clock.set(ISSUE_AT);
    expect(await made.look()).toEqual([]);
    expect((await made.account()).openCharge).toBeNull();
  });

  it.failing(
    'a trial never paid for is left alone: its first charge is the owner’s to ask for',
    async () => {
      const made = await world();
      expect((await made.look()).map(summary)).toEqual([
        { expired: [], issued: null, nextDueAt: null, rescheduled: true },
      ]);
      for (const now of [TRIAL_END, '2026-04-22T09:00:00.000Z']) {
        made.clock.set(now);
        expect(await made.look()).toEqual([]);
      }
      expect((await made.account()).charges).toEqual([]);
    },
  );
});

describe('when a look cannot finish', () => {
  it.failing(
    'nothing it did is kept, and the business is looked at again when its lease ends',
    async () => {
      const made = await paid('30000');
      await made.look();
      made.clock.set(ISSUE_AT);
      made.claims.failNext();
      expect(await errorOf(() => made.look())).toBe('TEST_CLAIMS_FAILED');

      const account = await made.account();
      expect(account.charges.map(({ charge }) => charge.status)).toEqual([
        'PAID',
      ]);
      expect(account.credit).toEqual({ XAF: '30000' });
      expect(account.subscription?.subscription.period).toEqual({
        startsAt: TRIAL_END,
        endsAt: PERIOD_END,
      });

      made.clock.set(later(ISSUE_AT, HOUR - 1));
      expect(await made.look()).toEqual([]);
      made.clock.set(later(ISSUE_AT, HOUR));
      expect((await made.look()).map(summary)).toEqual([
        {
          expired: [],
          issued: 'renewal PAID due 0',
          nextDueAt: NEXT_ISSUE_AT,
          rescheduled: true,
        },
      ]);
    },
  );

  it.failing(
    'a change noted while it looked is kept, and looked at again',
    async () => {
      const made = await paid();
      await made.look();
      made.clock.set(ISSUE_AT);
      const [taken] = await made.store.renewals.claimDue(
        ISSUE_AT,
        100,
        later(ISSUE_AT, HOUR),
      );
      if (!taken) throw new Error('no note was taken');
      // As a use case of the business would, meanwhile.
      await made.store.unitOfWork.tenant(SHOP, () =>
        made.store.renewals.noteDue(SHOP, ISSUE_AT),
      );

      expect(summary(await made.charging.renewDue({ note: taken }))).toEqual({
        expired: [],
        issued: 'renewal OPEN due 23000',
        nextDueAt: EXPIRE_AT,
        rescheduled: false,
      });
      expect((await made.look()).map(summary)).toEqual([
        { expired: [], issued: null, nextDueAt: EXPIRE_AT, rescheduled: true },
      ]);
    },
  );
});
