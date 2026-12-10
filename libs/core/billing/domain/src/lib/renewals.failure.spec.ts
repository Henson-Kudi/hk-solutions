import { outcomeOf, valueOf } from './pricing.fixtures';
import {
  RENEWAL_ERRORS,
  nextRenewalCheck,
  type RenewalFacts,
} from './renewals';

/**
 * ⚑ Money path: when HK's scheduler issues a renewal, expires a charge,
 * and looks at a business again (ADR 0077). These tests were written
 * before the code, against the contract in renewals.ts, and merged marked
 * `it.failing`. The implementation PR turns each into `it` and changes
 * nothing else here.
 *
 * The business paid for the period from 14 April to 14 May, 09:00 UTC. Its
 * renewal is issued 7 days before the end, on 7 May at 09:00, and is open
 * until its grace ends 7 days after, on 21 May at 09:00. The scheduler
 * waits 48 hours more before it expires a charge: until 23 May at 09:00.
 */

const INVALID = RENEWAL_ERRORS.FIELD_INVALID;
const ISSUE_AT = '2026-05-07T09:00:00.000Z';
const PERIOD_END = '2026-05-14T09:00:00.000Z';
const GRACE_END = '2026-05-21T09:00:00.000Z';
const EXPIRE_AT = '2026-05-23T09:00:00.000Z';
const POLICY = { graceDays: 7, renewalLeadDays: 7, expiryMarginHours: 48 };

const facts = (overrides: Partial<RenewalFacts> = {}): RenewalFacts => ({
  period: { startsAt: '2026-04-14T09:00:00.000Z', endsAt: PERIOD_END },
  cancelled: false,
  openCharges: [],
  now: '2026-04-20T10:00:00.000Z',
  policy: POLICY,
  ...overrides,
});

const renewal = {
  id: 'charge-r',
  kind: 'renewal',
  expiresAt: GRACE_END,
} as const;
/** An addition is open until the period ends (ADR 0051). */
const addition = {
  id: 'charge-a',
  kind: 'addition',
  expiresAt: PERIOD_END,
} as const;

describe('a paid period', () => {
  it.failing(
    'is not renewed before its lead days: the scheduler looks again when they begin',
    () => {
      expect(valueOf(nextRenewalCheck(facts()))).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: ISSUE_AT,
      });
      expect(
        valueOf(nextRenewalCheck(facts({ now: '2026-05-07T08:59:59.999Z' }))),
      ).toEqual({ expire: [], issueRenewal: false, nextAt: ISSUE_AT });
    },
  );

  it.failing('is renewed from the moment its lead days begin', () => {
    expect(valueOf(nextRenewalCheck(facts({ now: ISSUE_AT })))).toEqual({
      expire: [],
      issueRenewal: true,
      nextAt: ISSUE_AT,
    });
  });

  it.failing('is still renewed after it ended, while its grace lasts', () => {
    for (const now of [
      '2026-05-18T12:00:00.000Z',
      '2026-05-21T08:59:59.999Z',
    ]) {
      expect(valueOf(nextRenewalCheck(facts({ now })))).toEqual({
        expire: [],
        issueRenewal: true,
        nextAt: now,
      });
    }
  });

  it.failing(
    'is not renewed once its grace has ended: a restart is the owner’s to ask for',
    () => {
      for (const now of [GRACE_END, '2026-07-01T09:00:00.000Z']) {
        expect(valueOf(nextRenewalCheck(facts({ now })))).toEqual({
          expire: [],
          issueRenewal: false,
          nextAt: null,
        });
      }
    },
  );

  it.failing('with no lead days, is renewed when it ends', () => {
    const policy = { ...POLICY, renewalLeadDays: 0 };
    expect(valueOf(nextRenewalCheck(facts({ policy })))).toEqual({
      expire: [],
      issueRenewal: false,
      nextAt: PERIOD_END,
    });
    expect(
      valueOf(nextRenewalCheck(facts({ policy, now: PERIOD_END }))),
    ).toEqual({ expire: [], issueRenewal: true, nextAt: PERIOD_END });
  });

  it.failing('with no grace, is not renewed once it has ended', () => {
    const policy = { ...POLICY, graceDays: 0 };
    const last = '2026-05-14T08:59:59.999Z';
    expect(valueOf(nextRenewalCheck(facts({ policy, now: last })))).toEqual({
      expire: [],
      issueRenewal: true,
      nextAt: last,
    });
    expect(
      valueOf(nextRenewalCheck(facts({ policy, now: PERIOD_END }))),
    ).toEqual({ expire: [], issueRenewal: false, nextAt: null });
  });
});

describe('a charge already open', () => {
  it.failing(
    'for the period: nothing is issued, and the scheduler looks again when its margin ends',
    () => {
      const open = facts({
        now: '2026-05-10T09:00:00.000Z',
        openCharges: [renewal],
      });
      expect(valueOf(nextRenewalCheck(open))).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: EXPIRE_AT,
      });
    },
  );

  it.failing(
    'is expired only once its expiry and the margin after it have passed',
    () => {
      // Past its expiry, a payment received in time may still be confirmed.
      for (const now of [GRACE_END, '2026-05-23T08:59:59.999Z']) {
        expect(
          valueOf(nextRenewalCheck(facts({ now, openCharges: [renewal] }))),
        ).toEqual({ expire: [], issueRenewal: false, nextAt: EXPIRE_AT });
      }
      expect(
        valueOf(
          nextRenewalCheck(facts({ now: EXPIRE_AT, openCharges: [renewal] })),
        ),
      ).toEqual({ expire: ['charge-r'], issueRenewal: false, nextAt: null });
    },
  );

  it.failing('with no margin, is expired when it expires', () => {
    const policy = { ...POLICY, expiryMarginHours: 0 };
    expect(
      valueOf(nextRenewalCheck(facts({ policy, openCharges: [renewal] }))),
    ).toEqual({ expire: [], issueRenewal: false, nextAt: GRACE_END });
    expect(
      valueOf(
        nextRenewalCheck(
          facts({ policy, now: GRACE_END, openCharges: [renewal] }),
        ),
      ),
    ).toEqual({ expire: ['charge-r'], issueRenewal: false, nextAt: null });
  });

  it.failing(
    'of each kind that stops a renewal: a first payment or a restart the owner asked for',
    () => {
      for (const kind of ['first', 'restart', 'renewal'] as const) {
        const open = {
          id: 'charge-o',
          kind,
          expiresAt: '2026-05-12T09:00:00.000Z',
        };
        expect(
          valueOf(
            nextRenewalCheck(facts({ now: ISSUE_AT, openCharges: [open] })),
          ),
        ).toEqual({
          expire: [],
          issueRenewal: false,
          nextAt: '2026-05-14T09:00:00.000Z',
        });
      }
    },
  );

  it.failing(
    'for a period, expired now: the renewal is issued, if its time has come',
    () => {
      // A charge the owner asked for, which lapsed during the period.
      const lapsed = {
        id: 'charge-o',
        kind: 'renewal',
        expiresAt: '2026-05-05T09:00:00.000Z',
      } as const;
      expect(
        valueOf(
          nextRenewalCheck(facts({ now: ISSUE_AT, openCharges: [lapsed] })),
        ),
      ).toEqual({ expire: ['charge-o'], issueRenewal: true, nextAt: ISSUE_AT });
    },
  );

  it.failing(
    'for an addition: the renewal is still issued, and the earliest time is kept',
    () => {
      expect(
        valueOf(nextRenewalCheck(facts({ openCharges: [addition] }))),
      ).toEqual({ expire: [], issueRenewal: false, nextAt: ISSUE_AT });
      expect(
        valueOf(
          nextRenewalCheck(facts({ now: ISSUE_AT, openCharges: [addition] })),
        ),
      ).toEqual({ expire: [], issueRenewal: true, nextAt: ISSUE_AT });
    },
  );

  it.failing(
    'for both: the scheduler looks again when the earlier margin ends',
    () => {
      expect(
        valueOf(
          nextRenewalCheck(
            facts({
              now: '2026-05-08T09:00:00.000Z',
              openCharges: [renewal, addition],
            }),
          ),
        ),
      ).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: '2026-05-16T09:00:00.000Z',
      });
      expect(
        valueOf(
          nextRenewalCheck(
            facts({
              now: '2026-05-16T09:00:00.000Z',
              openCharges: [renewal, addition],
            }),
          ),
        ),
      ).toEqual({
        expire: ['charge-a'],
        issueRenewal: false,
        nextAt: EXPIRE_AT,
      });
    },
  );
});

describe('a subscription the scheduler does not renew', () => {
  it.failing(
    'cancelled: never renewed, and looked at only for what is open',
    () => {
      for (const now of ['2026-04-20T10:00:00.000Z', ISSUE_AT, PERIOD_END]) {
        expect(
          valueOf(nextRenewalCheck(facts({ cancelled: true, now }))),
        ).toEqual({ expire: [], issueRenewal: false, nextAt: null });
      }
      expect(
        valueOf(
          nextRenewalCheck(facts({ cancelled: true, openCharges: [addition] })),
        ),
      ).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: '2026-05-16T09:00:00.000Z',
      });
    },
  );

  it.failing(
    'on a trial it never paid for: its first charge is the owner’s to ask for',
    () => {
      expect(valueOf(nextRenewalCheck(facts({ period: null })))).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: null,
      });
      // The owner asked for it: the scheduler looks again when its margin ends.
      const first = {
        id: 'charge-f',
        kind: 'renewal',
        expiresAt: '2026-04-21T09:00:00.000Z',
      } as const;
      expect(
        valueOf(
          nextRenewalCheck(facts({ period: null, openCharges: [first] })),
        ),
      ).toEqual({
        expire: [],
        issueRenewal: false,
        nextAt: '2026-04-23T09:00:00.000Z',
      });
    },
  );
});

describe('what is refused', () => {
  it.failing('an instant that is not one, naming it', () => {
    expect(outcomeOf(nextRenewalCheck(facts({ now: 'soon' })))).toBe(
      `${INVALID} now invalid`,
    );
    expect(
      outcomeOf(
        nextRenewalCheck(
          facts({
            period: { startsAt: '2026-04-14T09:00:00.000Z', endsAt: 'later' },
          }),
        ),
      ),
    ).toBe(`${INVALID} period invalid`);
    expect(
      outcomeOf(
        nextRenewalCheck(
          facts({ openCharges: [{ ...renewal, expiresAt: 'later' }] }),
        ),
      ),
    ).toBe(`${INVALID} openCharges invalid`);
  });

  it.failing(
    'days and hours that are not whole numbers from 0, naming them',
    () => {
      for (const value of [-1, 1.5, Number.NaN]) {
        for (const field of [
          'graceDays',
          'renewalLeadDays',
          'expiryMarginHours',
        ] as const) {
          expect(
            outcomeOf(
              nextRenewalCheck(
                facts({ policy: { ...POLICY, [field]: value } }),
              ),
            ),
          ).toBe(`${INVALID} ${field} invalid`);
        }
      }
    },
  );
});
