import {
  CM_BOOK,
  type StandardTax,
  type TaxStanding,
} from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  Decimal,
  DomainError,
  err,
  isDomainError,
  ok,
  type Result,
} from '@hk/platform/universal';
import { BILLING_STAFF_PERMISSIONS, createBilling } from './billing';
import { createChanges } from './changes';
import { createCharging } from './charging';
import { chargeTaxConformance } from './conformance';
import {
  createFakeTrialStarter,
  createFixedBillingClock,
  createFixedBillingPolicy,
  createFixedBusinessProfiles,
  createFixedUsage,
  createInMemoryBillingStore,
  createRecordingBillingAudit,
  createRecordingClaims,
} from './in-memory';
import type { Actor, BusinessScope, ChargeTaxRates, StaffActor } from './ports';

/**
 * ⚑ Money path: HK's charges carry the tax of HK's standing in the
 * business's country (ADR 0128). Written before the code and merged with
 * each test the code must make pass marked `it.failing`. The code PR turns
 * each into `it` and changes nothing else here.
 *
 * A business in Douala subscribes to Sales, 15 000 francs a month before
 * tax, and adds Inventory halfway through a paid period (4 000 francs for
 * the days left). The pack's standard tax is faked at 19.25%, rounded to
 * the franc: its own tests cover its rates. Every id and number is
 * invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const COUNTRY = CM_BOOK.country;
const START = '2026-03-15T09:00:00.000Z';
const ISSUED = '2026-03-20T09:00:00.000Z';

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const pricing: StaffActor = {
  staffId: id(0x5a1),
  permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
};

const standing = (
  kind: TaxStanding['kind'],
  from = '2026-01-01T00:00:00.000Z',
  n = 1,
): TaxStanding => ({
  id: id(0x7a00 + n),
  country: COUNTRY,
  kind,
  taxNumber:
    kind === 'registered' || kind === 'by_customer' ? 'M099912345678Z' : null,
  from,
  setBy: pricing.staffId,
  setAt: '2026-01-01T00:00:00.000Z',
});

/** The pack's standard tax, faked: 19.25% to the franc. Records each question. */
const fakeRates = (answer?: Result<StandardTax>) => {
  const asked: Parameters<ChargeTaxRates['standardTax']>[0][] = [];
  const rates: ChargeTaxRates = {
    standardTax: (input) => {
      asked.push(input);
      if (answer) return answer;
      const tax = Decimal.from(input.net).times('0.1925').toFixed(0, 'HALF_UP');
      return ok({ amount: tax, taxCode: 'TVA_STD' });
    },
  };
  return { asked, rates };
};

const world = async (
  options: {
    standings?: readonly TaxStanding[];
    hasTaxNumber?: boolean;
    rates?: Result<StandardTax>;
  } = {},
) => {
  const store = createInMemoryBillingStore();
  const clock = createFixedBillingClock(START);
  const { asked, rates } = fakeRates(options.rates);
  const profiles = createFixedBusinessProfiles(
    {
      [`${SHOP.tenantId}/${SHOP.businessId}`]: {
        country: COUNTRY,
        timeZone: 'Africa/Douala',
        hasTaxNumber: options.hasTaxNumber ?? false,
      },
    },
    { [COUNTRY]: ['XAF'] },
  );
  const usage = createFixedUsage();
  const claims = createRecordingClaims();
  const policy = createFixedBillingPolicy();
  const trials = createFakeTrialStarter(clock);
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
    audit: createRecordingBillingAudit(),
    taxRates: rates,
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
    profiles,
    taxRates: rates,
  });
  await billing.publishPriceBook({ staff: pricing, book: CM_BOOK });
  await billing.startSubscription({
    scope: SHOP,
    actor: owner,
    products: ['sales'],
    cycle: 'monthly',
  });
  for (const each of options.standings ?? []) {
    await store.unitOfWork.system(() =>
      store.taxStandings.insertStanding(each),
    );
  }
  clock.set(ISSUED);

  const issue = () => charging.issuePeriodCharge({ scope: SHOP });
  const pay = (chargeId: string, amount: string, paymentId = 'pay-1') =>
    charging.confirmPayment({
      scope: SHOP,
      chargeId,
      paymentId,
      amount,
      currency: 'XAF',
      receivedAt: '2026-03-25T12:00:00.000Z',
    });
  const account = () => charging.getAccount({ scope: SHOP, actor: owner });
  return { store, clock, asked, charging, changes, issue, pay, account };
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
  for (const testCase of chargeTaxConformance) {
    it(testCase.name, () => testCase.run(createInMemoryBillingStore()));
  }
});

describe('a charge, under HK’s standing in the business’s country (ADR 0128)', () => {
  it('carries no tax while no standing is in effect, and the pack is not asked', async () => {
    const made = await world({
      standings: [standing('registered', '2026-03-20T09:00:00.001Z')],
    });
    const { charge } = await made.issue();
    expect(charge).toMatchObject({ amount: '15000', due: '15000' });
    expect('tax' in charge).toBe(false);
    expect(made.asked).toEqual([]);
  });

  it.failing(
    'adds the standard tax when HK is registered, asked of the pack for the business’s day',
    async () => {
      const made = await world({ standings: [standing('registered')] });
      const { charge } = await made.issue();
      expect(charge).toMatchObject({
        amount: '15000',
        tax: {
          treatment: 'standard',
          standingId: id(0x7a01),
          taxCode: 'TVA_STD',
          amount: '2888',
          total: '17888',
        },
        creditApplied: '0',
        due: '17888',
      });
      expect(made.asked).toEqual([
        { country: 'CM', currency: 'XAF', net: '15000', date: '2026-03-20' },
      ]);
    },
  );

  it.failing(
    'by customer: a business with a tax number accounts for the tax itself',
    async () => {
      const made = await world({
        standings: [standing('by_customer')],
        hasTaxNumber: true,
      });
      const { charge } = await made.issue();
      expect(charge).toMatchObject({
        tax: {
          treatment: 'reverse_charge',
          taxCode: null,
          amount: '0',
          total: '15000',
        },
        due: '15000',
      });
      expect(made.asked).toEqual([]);
    },
  );

  it.failing(
    'by customer: a business without one is charged the tax',
    async () => {
      const made = await world({
        standings: [standing('by_customer')],
        hasTaxNumber: false,
      });
      const { charge } = await made.issue();
      expect(charge).toMatchObject({
        tax: { treatment: 'standard', amount: '2888', total: '17888' },
        due: '17888',
      });
    },
  );

  it.failing(
    'keeps the tax it was issued with when a later standing is set',
    async () => {
      const made = await world({ standings: [standing('registered')] });
      const issued = await made.issue();
      await made.store.unitOfWork.system(() =>
        made.store.taxStandings.insertStanding(
          standing('not_liable', '2026-03-20T09:00:01.000Z', 2),
        ),
      );
      made.clock.set('2026-03-21T09:00:00.000Z');
      const open = (await made.account()).openCharge;
      expect(open?.charge.tax).toEqual(issued.charge.tax);
      expect(open?.charge).toMatchObject({
        tax: { treatment: 'standard' },
        due: '17888',
      });
    },
  );

  it.failing(
    'is settled only by the total: the price alone becomes credit',
    async () => {
      const made = await world({ standings: [standing('registered')] });
      const { charge } = await made.issue();
      const short = await made.pay(charge.id, '15000', 'pay-short');
      expect(short.record).toMatchObject({
        outcome: 'credited',
        reason: 'amount_mismatch',
      });
      const whole = await made.pay(charge.id, '17888', 'pay-whole');
      expect(whole.record).toMatchObject({ outcome: 'paid' });
    },
  );

  it.failing(
    'is not issued when the pack has no rate for the day, and nothing is stored',
    async () => {
      const gap = new DomainError(
        'RATE_NOT_IN_EFFECT',
        'No rate covers the date.',
        {
          kind: 'invariant',
        },
      );
      const made = await world({
        standings: [standing('registered')],
        rates: err(gap),
      });
      expect(await errorOf(() => made.issue())).toBe('RATE_NOT_IN_EFFECT');
      expect((await made.account()).charges).toEqual([]);
    },
  );

  it.failing(
    'an addition carries the tax too, on what the days left cost',
    async () => {
      const made = await world({ standings: [standing('registered')] });
      const first = await made.issue();
      await made.pay(first.charge.id, first.charge.due, 'pay-first');
      // 15 of the period's 30 days are left: 8 000 x 15 / 30 = 4 000.
      made.clock.set('2026-04-29T09:00:00.000Z');
      const change = await made.changes.addProducts({
        scope: SHOP,
        actor: owner,
        products: ['inventory'],
      });
      expect(change.addition?.charge).toMatchObject({
        kind: 'addition',
        amount: '4000',
        tax: { treatment: 'standard', amount: '770', total: '4770' },
        due: '4770',
      });
    },
  );
});
