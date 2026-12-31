import {
  TAX_STANDING_ERRORS,
  type PriceBook,
  type TaxStanding,
} from '@hk/core/billing/domain';
import {
  expectDomainError,
  expectEqual,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { DomainError } from '@hk/platform/universal';
import { BILLING_APP_ERRORS } from './billing';
import type {
  BillingUnitOfWork,
  BusinessScope,
  ChargeRepository,
  CreditEntry,
  CreditLedger,
  PaymentLog,
  PaymentRecord,
  PriceBookStore,
  RenewalNote,
  RenewalNotes,
  StoredCharge,
  StoredSubscription,
  SubscriptionRepository,
  TaxStandingStore,
} from './ports';

/**
 * What every storage of billing must do, including keeping businesses
 * apart. Each case starts with empty storage. Every id and price here is
 * invented.
 */
export interface BillingStorageSubject {
  priceBooks: PriceBookStore;
  subscriptions: SubscriptionRepository;
  charges: ChargeRepository;
  credit: CreditLedger;
  payments: PaymentLog;
  unitOfWork: BillingUnitOfWork;
  /** Every use case notes the business it changed (ADR 0077). */
  renewals: RenewalNotes;
  /** HK's own standing for tax in each country (ADR 0127). */
  taxStandings: TaxStandingStore;
}

type BillingCase = ConformanceCase<BillingStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const A: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const B: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

/** A small book: the storage does not judge it, it keeps it. */
const book = (overrides: Partial<PriceBook> = {}): PriceBook => ({
  id: 'book-1',
  country: 'XX',
  currency: 'XAF',
  version: 1,
  tenantId: null,
  base: { monthly: '5000', included: { users: 2 } },
  products: { sales: { monthly: '10000', included: {} } },
  meters: { users: [{ upTo: null, unitPrice: '1500' }] },
  bundles: [],
  yearlyMonthsCharged: 10,
  trialDays: 30,
  ...overrides,
});

const stored = (
  overrides: Partial<StoredSubscription> = {},
): StoredSubscription => ({
  subscription: {
    id: id(0x5b01),
    priceBookId: 'book-1',
    priceBookVersion: 1,
    products: ['sales'],
    cycle: 'monthly',
    anchorDay: 1,
    period: null,
    pending: { removeProducts: [], cycle: null, priceBook: null },
    cancelled: false,
  },
  trialEndsAt: '2026-04-14T09:00:00.000Z',
  version: 1,
  ...overrides,
});

/** A standing as staff set it. The tax number is invented. */
const standing = (overrides: Partial<TaxStanding> = {}): TaxStanding => ({
  id: id(0x7a01),
  country: 'XX',
  kind: 'registered',
  taxNumber: 'XX-0001',
  from: '2027-02-01T00:00:00.000Z',
  setBy: id(0x5701),
  setAt: '2027-01-10T08:00:00.000Z',
  ...overrides,
});

export const taxStandingStoreConformance: readonly BillingCase[] = [
  {
    name: 'keeps every standing of a country as set, the earliest first, apart from other countries',
    run: async ({ taxStandings, unitOfWork }) => {
      const later = standing({
        id: id(0x7a02),
        kind: 'not_liable',
        taxNumber: null,
        from: '2027-06-01T00:00:00.000Z',
      });
      const other = standing({ id: id(0x7a03), country: 'YY' });
      await unitOfWork.system(async () => {
        await taxStandings.insertStanding(later);
        await taxStandings.insertStanding(standing());
        await taxStandings.insertStanding(other);
      });
      await unitOfWork.system(async () => {
        expectEqual(
          await taxStandings.standingsOf('XX'),
          [standing(), later],
          'the country’s, earliest first',
        );
        expectEqual(await taxStandings.standingsOf('YY'), [other], 'apart');
        expectEqual(await taxStandings.standingsOf('ZZ'), [], 'none');
      });
    },
  },
  {
    name: 'refuses a second standing of a country from the same instant',
    run: async ({ taxStandings, unitOfWork }) => {
      await unitOfWork.system(() => taxStandings.insertStanding(standing()));
      await expectDomainError(
        () =>
          unitOfWork.system(() =>
            taxStandings.insertStanding(
              standing({ id: id(0x7a09), kind: 'not_liable', taxNumber: null }),
            ),
          ),
        TAX_STANDING_ERRORS.EXISTS,
      );
      expectEqual(
        await unitOfWork.system(() => taxStandings.standingsOf('XX')),
        [standing()],
        'the first is kept',
      );
    },
  },
  {
    name: 'is read inside a business’s unit of work too, as a charge reads it',
    run: async ({ taxStandings, unitOfWork }) => {
      await unitOfWork.system(() => taxStandings.insertStanding(standing()));
      expectEqual(
        await unitOfWork.tenant(A, () => taxStandings.standingsOf('XX')),
        [standing()],
        'read in a business',
      );
    },
  },
  {
    name: 'writes nothing when its unit of work fails',
    run: async ({ taxStandings, unitOfWork }) => {
      await unitOfWork
        .system(async () => {
          await taxStandings.insertStanding(standing());
          throw new DomainError('TEST_FAILED', 'The change failed.');
        })
        .catch(() => undefined);
      expectEqual(
        await unitOfWork.system(() => taxStandings.standingsOf('XX')),
        [],
        'undone',
      );
    },
  },
];

export const priceBookStoreConformance: readonly BillingCase[] = [
  {
    name: 'keeps every version of a book, and gives the latest of a country',
    run: async ({ priceBooks, unitOfWork }) => {
      const second = book({ id: 'book-2', version: 2, trialDays: 14 });
      await unitOfWork.system(async () => {
        await priceBooks.insertBook(book());
        await priceBooks.insertBook(second);
        await priceBooks.insertBook(book({ id: 'book-yy', country: 'YY' }));
      });
      await unitOfWork.system(async () => {
        expectEqual(await priceBooks.latestBook('XX', null), second, 'latest');
        expectEqual(
          await priceBooks.findBook('book-1'),
          book(),
          'the first is kept as published',
        );
        expectEqual(await priceBooks.findBook('book-9'), null, 'none');
        expectEqual(
          await priceBooks.latestBook('ZZ', null),
          null,
          'no book for the country',
        );
      });
    },
  },
  {
    name: 'keeps a tenant’s negotiated books apart from the public ones',
    run: async ({ priceBooks, unitOfWork }) => {
      const negotiated = book({ id: 'book-t1', tenantId: id(0xf001) });
      await unitOfWork.system(async () => {
        await priceBooks.insertBook(book());
        await priceBooks.insertBook(book({ id: 'book-2', version: 2 }));
        // Version 1 again: a tenant's books count from 1 on their own.
        await priceBooks.insertBook(negotiated);
      });
      await unitOfWork.system(async () => {
        expectEqual(
          await priceBooks.latestBook('XX', id(0xf001)),
          negotiated,
          'the tenant’s',
        );
        expectEqual(
          (await priceBooks.latestBook('XX', null))?.id,
          'book-2',
          'the public one',
        );
        expectEqual(
          await priceBooks.latestBook('XX', id(0xf002)),
          null,
          'another tenant has none',
        );
      });
    },
  },
  {
    name: 'gives a tenant its own latest book, to nobody else, and refuses it a version twice',
    run: async ({ priceBooks, unitOfWork }) => {
      const tenant = id(0xf001);
      const newer = book({ id: 'book-t2', tenantId: tenant, version: 2 });
      await unitOfWork.system(async () => {
        await priceBooks.insertBook(book());
        await priceBooks.insertBook(book({ id: 'book-t1', tenantId: tenant }));
        await priceBooks.insertBook(newer);
      });
      await unitOfWork.system(async () => {
        expectEqual(
          await priceBooks.latestBook('XX', tenant),
          newer,
          'its own',
        );
        // The tenant's version 2 is newer than the public version 1, and is not public.
        expectEqual(await priceBooks.latestBook('XX', null), book(), 'public');
      });
      await expectDomainError(
        () =>
          unitOfWork.system(() =>
            priceBooks.insertBook(
              book({ id: 'book-t3', tenantId: tenant, version: 2 }),
            ),
          ),
        BILLING_APP_ERRORS.PRICE_BOOK_EXISTS,
      );
      // Another tenant may have a version 2 of its own.
      await unitOfWork.system(() =>
        priceBooks.insertBook(
          book({ id: 'book-u2', tenantId: id(0xf002), version: 2 }),
        ),
      );
    },
  },
  {
    name: 'refuses an id twice, and a version twice for a country and tenant',
    run: async ({ priceBooks, unitOfWork }) => {
      await unitOfWork.system(() => priceBooks.insertBook(book()));
      for (const again of [book({ version: 2 }), book({ id: 'book-2' })]) {
        await expectDomainError(
          () => unitOfWork.system(() => priceBooks.insertBook(again)),
          BILLING_APP_ERRORS.PRICE_BOOK_EXISTS,
        );
      }
    },
  },
  {
    name: 'forgets a book whose unit of work failed',
    run: async ({ priceBooks, unitOfWork }) => {
      await expectDomainError(
        () =>
          unitOfWork.system(async () => {
            await priceBooks.insertBook(book());
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(
        await unitOfWork.system(() => priceBooks.findBook('book-1')),
        null,
        'gone',
      );
    },
  },
];

export const subscriptionRepositoryConformance: readonly BillingCase[] = [
  {
    name: 'gives a business its one subscription, and none before it has one',
    run: async ({ subscriptions, unitOfWork }) => {
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.getSubscription()),
        null,
        'none yet',
      );
      await unitOfWork.tenant(A, () =>
        subscriptions.insertSubscription(stored()),
      );
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.getSubscription()),
        stored(),
        'read back',
      );
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, () =>
            subscriptions.insertSubscription(
              stored({
                subscription: { ...stored().subscription, id: id(0x5b02) },
              }),
            ),
          ),
        BILLING_APP_ERRORS.SUBSCRIPTION_EXISTS,
      );
    },
  },
  {
    name: 'saves it at its next version, and refuses a save from another version',
    run: async ({ subscriptions, unitOfWork }) => {
      await unitOfWork.tenant(A, () =>
        subscriptions.insertSubscription(stored()),
      );
      const paid = stored({
        subscription: {
          ...stored().subscription,
          anchorDay: 14,
          period: {
            startsAt: '2026-04-14T09:00:00.000Z',
            endsAt: '2026-05-14T09:00:00.000Z',
          },
          pending: {
            removeProducts: ['sales'],
            cycle: 'yearly',
            priceBook: {
              id: 'book-2',
              version: 2,
              from: '2026-06-01T00:00:00.000Z',
            },
          },
        },
      });
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.saveSubscription(paid)),
        { ...paid, version: 2 },
        'saved',
      );
      for (const version of [1, 3]) {
        await expectDomainError(
          () =>
            unitOfWork.tenant(A, () =>
              subscriptions.saveSubscription({ ...paid, version }),
            ),
          BILLING_APP_ERRORS.CHANGED_MEANWHILE,
        );
      }
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.getSubscription()),
        { ...paid, version: 2 },
        'read back',
      );
    },
  },
  {
    name: 'one business never sees or changes another’s subscription',
    run: async ({ subscriptions, unitOfWork }) => {
      await unitOfWork.tenant(A, () =>
        subscriptions.insertSubscription(stored()),
      );
      await unitOfWork.tenant(B, async () => {
        expectEqual(await subscriptions.getSubscription(), null, 'hidden');
        await expectDomainError(
          () => subscriptions.saveSubscription(stored()),
          BILLING_APP_ERRORS.CHANGED_MEANWHILE,
        );
      });
      await unitOfWork.tenant(B, () =>
        subscriptions.insertSubscription(
          stored({
            subscription: { ...stored().subscription, id: id(0x5b02) },
            trialEndsAt: null,
          }),
        ),
      );
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.getSubscription()),
        stored(),
        'untouched',
      );
    },
  },
  {
    name: 'forgets a subscription whose unit of work failed',
    run: async ({ subscriptions, unitOfWork }) => {
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, async () => {
            await subscriptions.insertSubscription(stored());
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(
        await unitOfWork.tenant(A, () => subscriptions.getSubscription()),
        null,
        'gone',
      );
    },
  },
];

const charge = (
  n: number,
  overrides: Partial<StoredCharge['charge']> = {},
): StoredCharge => ({
  charge: {
    id: id(0xc400 + n),
    kind: 'renewal',
    currency: 'XAF',
    amount: '23000',
    creditApplied: '0',
    due: '23000',
    status: 'OPEN',
    collection: 'manual',
    issuedAt: `2026-04-0${n}T08:00:00.000Z`,
    expiresAt: '2026-04-22T08:00:00.000Z',
    paidAt: null,
    ...overrides,
  },
  terms: {
    priceBookId: 'book-1',
    priceBookVersion: 1,
    products: ['sales'],
    cycle: 'monthly',
    usage: { users: 3 },
    quote: {
      currency: 'XAF',
      cycle: 'monthly',
      lines: [{ kind: 'base', key: 'base', quantity: 1, amount: '23000' }],
      monthly: '23000',
      periodMonths: 1,
      monthsCharged: 1,
      total: '23000',
      included: { users: 2 },
      extras: { users: 1 },
    },
  },
});

export const chargeRepositoryConformance: readonly BillingCase[] = [
  {
    name: 'keeps charges with their terms, lists them newest first, and finds the open one',
    run: async ({ charges, unitOfWork }) => {
      const paid = charge(1, {
        status: 'PAID',
        paidAt: '2026-04-02T08:00:00.000Z',
      });
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(paid);
        await charges.insertCharge(charge(2));
      });
      await unitOfWork.tenant(A, async () => {
        expectEqual(
          await charges.listCharges(),
          [charge(2), paid],
          'newest first',
        );
        expectEqual(await charges.findCharge(paid.charge.id), paid, 'found');
        expectEqual(await charges.findCharge(id(0xc499)), null, 'none');
        expectEqual(await charges.findOpenCharge(), charge(2), 'the open one');
      });
      await expectDomainError(
        () => unitOfWork.tenant(A, () => charges.insertCharge(charge(2))),
        'BILLING_FIELD_INVALID',
      );
    },
  },
  {
    name: 'saves how a charge stands, and nothing else about it',
    run: async ({ charges, unitOfWork }) => {
      await unitOfWork.tenant(A, () => charges.insertCharge(charge(1)));
      await unitOfWork.tenant(A, () =>
        charges.saveCharge(
          {
            ...charge(1).charge,
            status: 'PAID',
            paidAt: '2026-04-05T08:00:00.000Z',
            // Not saved: an issued amount never changes.
            amount: '1',
            due: '1',
          },
          'OPEN',
        ),
      );
      await unitOfWork.tenant(A, async () => {
        expectEqual(
          await charges.findCharge(charge(1).charge.id),
          charge(1, { status: 'PAID', paidAt: '2026-04-05T08:00:00.000Z' }),
          'paid, as issued',
        );
        expectEqual(await charges.findOpenCharge(), null, 'none open');
      });
    },
  },
  {
    name: 'one business never sees or changes another’s charges',
    run: async ({ charges, unitOfWork }) => {
      await unitOfWork.tenant(A, () => charges.insertCharge(charge(1)));
      await unitOfWork.tenant(B, async () => {
        expectEqual(await charges.listCharges(), [], 'none');
        expectEqual(
          await charges.findCharge(charge(1).charge.id),
          null,
          'hidden',
        );
        expectEqual(await charges.findOpenCharge(), null, 'none open');
        await charges.saveCharge(
          { ...charge(1).charge, status: 'CANCELLED' },
          'OPEN',
        );
      });
      expectEqual(
        await unitOfWork.tenant(A, () => charges.findOpenCharge()),
        charge(1),
        'untouched',
      );
    },
  },
];

const entry = (
  n: number,
  amount: string,
  overrides: Partial<CreditEntry> = {},
): CreditEntry => ({
  id: id(0xce00 + n),
  currency: 'XAF',
  amount,
  reason: 'payment_credited',
  chargeId: id(0xc401),
  paymentId: `payment-${n}`,
  at: `2026-04-0${n}T08:00:00.000Z`,
  ...overrides,
});

/** Charges for additions (ADR 0051): they are open beside a period's charge. */
/**
 * ⚑ A charge keeps the tax it was issued with (ADR 0128). Written before
 * the code: in memory it passes, and each storage that drops the tax runs
 * it as `it.failing` until the code PR.
 */
export const chargeTaxConformance: readonly BillingCase[] = [
  {
    name: 'keeps a charge’s tax as it was issued, and a charge without one without one',
    run: async ({ charges, unitOfWork }) => {
      const taxed = charge(1, {
        due: '27428',
        tax: {
          treatment: 'standard',
          standingId: id(0x7a01),
          taxCode: 'TVA_STD',
          amount: '4428',
          total: '27428',
        },
      });
      const reverse = charge(2, {
        status: 'PAID',
        paidAt: '2026-04-02T08:00:00.000Z',
        tax: {
          treatment: 'reverse_charge',
          standingId: id(0x7a02),
          taxCode: null,
          amount: '0',
          total: '23000',
        },
      });
      const untaxed = charge(3, {
        status: 'PAID',
        paidAt: '2026-04-03T08:00:00.000Z',
      });
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(reverse);
        await charges.insertCharge(untaxed);
        await charges.insertCharge(taxed);
      });
      await unitOfWork.tenant(A, async () => {
        expectEqual(
          await charges.findCharge(taxed.charge.id),
          taxed,
          'the standard tax',
        );
        expectEqual(
          await charges.findCharge(reverse.charge.id),
          reverse,
          'a reverse charge',
        );
        expectEqual(
          await charges.findCharge(untaxed.charge.id),
          untaxed,
          'no tax',
        );
        expectEqual(await charges.findOpenCharge(), taxed, 'the open one');
      });
    },
  },
];

export const additionChargeConformance: readonly BillingCase[] = [
  {
    name: 'keeps an open addition apart from the open charge for a period',
    run: async ({ charges, unitOfWork }) => {
      const addition = charge(2, { kind: 'addition' });
      await unitOfWork.tenant(A, () => charges.insertCharge(addition));
      await unitOfWork.tenant(A, async () => {
        expectEqual(await charges.findOpenCharge(), null, 'no period charge');
        expectEqual(await charges.findOpenAddition(), addition, 'the addition');
      });
      await unitOfWork.tenant(A, () => charges.insertCharge(charge(1)));
      await unitOfWork.tenant(A, async () => {
        expectEqual(await charges.findOpenCharge(), charge(1), 'the renewal');
        expectEqual(await charges.findOpenAddition(), addition, 'still there');
        await charges.saveCharge(
          { ...addition.charge, status: 'CANCELLED' },
          'OPEN',
        );
      });
      await unitOfWork.tenant(A, async () => {
        expectEqual(await charges.findOpenAddition(), null, 'cancelled');
        expectEqual(await charges.findOpenCharge(), charge(1), 'untouched');
      });
      expectEqual(
        await unitOfWork.tenant(B, () => charges.findOpenAddition()),
        null,
        'another business',
      );
    },
  },
];

export const creditLedgerConformance: readonly BillingCase[] = [
  {
    name: 'adds its lines up into a balance per currency, and lists them oldest first',
    run: async ({ charges, credit, unitOfWork }) => {
      expectEqual(
        await unitOfWork.tenant(A, () => credit.balance('XAF')),
        '0',
        'nothing yet',
      );
      // Every line names a charge of the business, as the use cases' do.
      await unitOfWork.tenant(A, () => charges.insertCharge(charge(1)));
      const lines = [
        entry(1, '23000'),
        entry(2, '-5000', { reason: 'credit_applied', paymentId: null }),
        entry(3, '120.50', { currency: 'AED' }),
      ];
      await unitOfWork.tenant(A, async () => {
        for (const line of lines) await credit.addEntry(line);
      });
      await unitOfWork.tenant(A, async () => {
        expectEqual(await credit.balance('XAF'), '18000', 'francs');
        expectEqual(await credit.balance('AED'), '120.5', 'dirhams');
        expectEqual(await credit.listEntries(), lines, 'lines');
      });
    },
  },
  {
    name: 'never goes below zero, and takes a line once',
    run: async ({ charges, credit, unitOfWork }) => {
      const applied = { reason: 'credit_applied', paymentId: null } as const;
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(charge(1));
        await credit.addEntry(entry(1, '5000'));
      });
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, () =>
            credit.addEntry(entry(2, '-5001', applied)),
          ),
        'BILLING_FIELD_INVALID',
      );
      await expectDomainError(
        () => unitOfWork.tenant(A, () => credit.addEntry(entry(1, '1'))),
        'BILLING_FIELD_INVALID',
      );
      await unitOfWork.tenant(A, () =>
        credit.addEntry(entry(3, '-5000', applied)),
      );
      expectEqual(
        await unitOfWork.tenant(A, () => credit.balance('XAF')),
        '0',
        'used up',
      );
    },
  },
  {
    name: 'keeps each business’s credit apart, and forgets what a failed unit of work added',
    run: async ({ charges, credit, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(charge(1));
        await credit.addEntry(entry(1, '5000'));
      });
      expectEqual(
        await unitOfWork.tenant(B, () => credit.balance('XAF')),
        '0',
        'another business',
      );
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, async () => {
            await credit.addEntry(entry(2, '1000'));
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(
        await unitOfWork.tenant(A, () => credit.balance('XAF')),
        '5000',
        'unchanged',
      );
    },
  },
];

const payment = (overrides: Partial<PaymentRecord> = {}): PaymentRecord => ({
  paymentId: 'payment-1',
  chargeId: id(0xc401),
  amount: '23000',
  currency: 'XAF',
  receivedAt: '2026-04-05T08:00:00.000Z',
  outcome: 'paid',
  reason: null,
  ...overrides,
});

export const paymentLogConformance: readonly BillingCase[] = [
  {
    name: 'records a payment once, and finds it by its id',
    run: async ({ charges, payments, unitOfWork }) => {
      expectEqual(
        await unitOfWork.tenant(A, () => payments.findPayment('payment-1')),
        null,
        'not yet',
      );
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(charge(1));
        await payments.insertPayment(payment());
      });
      expectEqual(
        await unitOfWork.tenant(A, () => payments.findPayment('payment-1')),
        payment(),
        'found',
      );
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, () =>
            payments.insertPayment(
              payment({
                amount: '1',
                outcome: 'credited',
                reason: 'amount_mismatch',
              }),
            ),
          ),
        'BILLING_FIELD_INVALID',
      );
    },
  },
  {
    name: 'keeps each business’s payments apart',
    run: async ({ charges, payments, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(charge(1));
        await payments.insertPayment(payment());
      });
      // The same payment id, in another business, for a charge of its own.
      await unitOfWork.tenant(B, async () => {
        expectEqual(await payments.findPayment('payment-1'), null, 'hidden');
        await charges.insertCharge(charge(2));
        await payments.insertPayment(
          payment({
            chargeId: charge(2).charge.id,
            outcome: 'credited',
            reason: 'expired',
          }),
        );
      });
      expectEqual(
        await unitOfWork.tenant(A, () => payments.findPayment('payment-1')),
        payment(),
        'untouched',
      );
    },
  },
];

/**
 * A charge changes only while it is as it was read (ADR 0077), so that an
 * expiry and a payment that meet cannot both count.
 */
export const chargeStatusGuardConformance: readonly BillingCase[] = [
  {
    name: 'saves a charge only while its status is still the one it was read with',
    run: async ({ charges, unitOfWork }) => {
      const paidAt = '2026-04-05T08:00:00.000Z';
      const paid = { ...charge(1).charge, status: 'PAID' as const, paidAt };
      await unitOfWork.tenant(A, () => charges.insertCharge(charge(1)));
      await unitOfWork.tenant(A, () => charges.saveCharge(paid, 'OPEN'));
      // Read open by someone else before it was paid: refused.
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, () =>
            charges.saveCharge(
              { ...charge(1).charge, status: 'EXPIRED' },
              'OPEN',
            ),
          ),
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      expectEqual(
        await unitOfWork.tenant(A, () =>
          charges.findCharge(charge(1).charge.id),
        ),
        charge(1, { status: 'PAID', paidAt }),
        'still paid',
      );
      // Read as it stands now, it is saved.
      await unitOfWork.tenant(A, () => charges.saveCharge(paid, 'PAID'));
    },
  },
  {
    name: 'a refused save undoes everything else in its unit of work',
    run: async ({ charges, credit, unitOfWork }) => {
      await unitOfWork.tenant(A, async () => {
        await charges.insertCharge(
          charge(1, { creditApplied: '5000', due: '18000' }),
        );
        await charges.saveCharge(
          { ...charge(1).charge, status: 'CANCELLED' },
          'OPEN',
        );
      });
      // An expiry that read it open gives its credit back, then is refused.
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, async () => {
            await credit.addEntry({
              id: id(0xce91),
              currency: 'XAF',
              amount: '5000',
              reason: 'credit_returned',
              chargeId: charge(1).charge.id,
              paymentId: null,
              at: '2026-04-23T08:00:00.000Z',
            });
            await charges.saveCharge(
              { ...charge(1).charge, status: 'EXPIRED' },
              'OPEN',
            );
          }),
        BILLING_APP_ERRORS.CHANGED_MEANWHILE,
      );
      expectEqual(
        await unitOfWork.tenant(A, () => credit.listEntries()),
        [],
        'no credit given back',
      );
    },
  },
];

export interface RenewalNotesSubject {
  notes: RenewalNotes;
  /** Two different businesses. Each case starts with no notes at all. */
  scopeA: BusinessScope;
  scopeB: BusinessScope;
  /**
   * Runs noteDue and reschedule in the business's unit of work, as the use
   * cases do: a tenant transaction on PostgreSQL.
   */
  within<T>(scope: BusinessScope, action: () => Promise<T>): Promise<T>;
}

type NotesCase = ConformanceCase<RenewalNotesSubject>;

const minute = (n: number): string =>
  new Date(Date.UTC(2026, 11, 10, 12, n)).toISOString();

/** Which business each note is for, and when it is due: revisions are the storage's own. */
const placesOf = (notes: readonly RenewalNote[]) =>
  notes.map(({ tenantId, businessId, dueAt }) => ({
    tenantId,
    businessId,
    dueAt,
  }));

const place = (scope: BusinessScope, dueAt: string) => ({ ...scope, dueAt });

/** Notes for the renewals scheduler (ADR 0077). */
export const renewalNotesConformance: readonly NotesCase[] = [
  {
    name: 'a note is taken once it is due, and not before, and moved to its lease',
    run: async ({ notes, scopeA, within }) => {
      await within(scopeA, () => notes.noteDue(scopeA, minute(10)));
      expectEqual(
        await notes.claimDue(minute(9), 10, minute(20)),
        [],
        'before it is due',
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(10), 10, minute(20))),
        [place(scopeA, minute(20))],
        'when it is due',
      );
      expectEqual(
        await notes.claimDue(minute(19), 10, minute(30)),
        [],
        'during its lease',
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(20), 10, minute(30))),
        [place(scopeA, minute(30))],
        'when its lease ends',
      );
    },
  },
  {
    name: 'a note due earlier is kept, and a later one only ever brings it forward',
    run: async ({ notes, scopeA, scopeB, within }) => {
      await within(scopeA, async () => {
        await notes.noteDue(scopeA, minute(10));
        await notes.noteDue(scopeA, minute(30));
      });
      await within(scopeB, () => notes.noteDue(scopeB, minute(30)));
      await within(scopeB, () => notes.noteDue(scopeB, minute(5)));
      expectEqual(
        placesOf(await notes.claimDue(minute(9), 10, minute(40))),
        [place(scopeB, minute(40))],
        'brought forward',
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(10), 10, minute(40))),
        [place(scopeA, minute(40))],
        'kept',
      );
    },
  },
  {
    name: 'takes the earliest first, up to the limit',
    run: async ({ notes, scopeA, scopeB, within }) => {
      await within(scopeA, () => notes.noteDue(scopeA, minute(10)));
      await within(scopeB, () => notes.noteDue(scopeB, minute(5)));
      expectEqual(
        placesOf(await notes.claimDue(minute(10), 1, minute(40))),
        [place(scopeB, minute(40))],
        'the earliest',
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(10), 1, minute(40))),
        [place(scopeA, minute(40))],
        'then the next',
      );
    },
  },
  {
    name: 'after a look, the note moves to its next time, or goes',
    run: async ({ notes, scopeA, within }) => {
      await within(scopeA, () => notes.noteDue(scopeA, minute(0)));
      const [taken] = await notes.claimDue(minute(1), 10, minute(11));
      if (!taken) throw new Error('no note was taken');
      expectEqual(
        await within(scopeA, () => notes.reschedule(taken, minute(50))),
        true,
        'saved',
      );
      expectEqual(
        await notes.claimDue(minute(49), 10, minute(60)),
        [],
        'not before its next time',
      );
      const [again] = await notes.claimDue(minute(50), 10, minute(60));
      if (!again) throw new Error('the note was not taken again');
      expectEqual(
        await within(scopeA, () => notes.reschedule(again, null)),
        true,
        'removed',
      );
      expectEqual(
        await notes.claimDue(minute(59 * 24), 10, minute(60 * 24)),
        [],
        'gone',
      );
    },
  },
  {
    name: 'a note made while its business was looked at is kept',
    run: async ({ notes, scopeA, within }) => {
      await within(scopeA, () => notes.noteDue(scopeA, minute(0)));
      const [taken] = await notes.claimDue(minute(1), 10, minute(11));
      if (!taken) throw new Error('no note was taken');
      await within(scopeA, () => notes.noteDue(scopeA, minute(2)));
      expectEqual(
        await within(scopeA, () => notes.reschedule(taken, minute(50))),
        false,
        'not saved',
      );
      const [made] = await notes.claimDue(minute(2), 10, minute(12));
      if (!made) throw new Error('the note made meanwhile was lost');
      // Even when it is due no earlier than the lease: it is still kept.
      await within(scopeA, () => notes.noteDue(scopeA, minute(40)));
      expectEqual(
        await within(scopeA, () => notes.reschedule(made, null)),
        false,
        'not removed',
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(12), 10, minute(22))),
        [place(scopeA, minute(22))],
        'still there',
      );
    },
  },
  {
    name: 'a look whose note another worker took after its lease ended saves nothing',
    run: async ({ notes, scopeA, within }) => {
      await within(scopeA, () => notes.noteDue(scopeA, minute(0)));
      const [first] = await notes.claimDue(minute(1), 10, minute(5));
      const [second] = await notes.claimDue(minute(5), 10, minute(15));
      if (!first || !second) throw new Error('a note was not taken');
      expectEqual(
        await within(scopeA, () => notes.reschedule(first, minute(50))),
        false,
        'the first worker’s look',
      );
      expectEqual(
        await within(scopeA, () => notes.reschedule(second, minute(50))),
        true,
        'the second worker’s look',
      );
    },
  },
  {
    name: 'a note is only ever about the business whose work is running',
    run: async ({ notes, scopeA, scopeB, within }) => {
      await expectDomainError(
        () => within(scopeA, () => notes.noteDue(scopeB, minute(1))),
        BILLING_APP_ERRORS.SCOPE_MISMATCH,
      );
      await within(scopeA, () => notes.noteDue(scopeA, minute(1)));
      const [taken] = await notes.claimDue(minute(1), 10, minute(11));
      if (!taken) throw new Error('no note was taken');
      await expectDomainError(
        () => within(scopeB, () => notes.reschedule(taken, null)),
        BILLING_APP_ERRORS.SCOPE_MISMATCH,
      );
      expectEqual(
        placesOf(await notes.claimDue(minute(11), 10, minute(21))),
        [place(scopeA, minute(21))],
        'only its own',
      );
    },
  },
  {
    name: 'a note written in a unit of work that is undone is undone with it',
    run: async ({ notes, scopeA, within }) => {
      const undone = async (action: () => Promise<unknown>): Promise<void> => {
        try {
          await within(scopeA, async () => {
            await action();
            throw new Error('undone');
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'undone') {
            throw error;
          }
        }
      };
      await undone(() => notes.noteDue(scopeA, minute(1)));
      expectEqual(
        await notes.claimDue(minute(1), 10, minute(11)),
        [],
        'the note',
      );
      await within(scopeA, () => notes.noteDue(scopeA, minute(1)));
      const [taken] = await notes.claimDue(minute(1), 10, minute(11));
      if (!taken) throw new Error('no note was taken');
      await undone(() => notes.reschedule(taken, null));
      expectEqual(
        placesOf(await notes.claimDue(minute(11), 10, minute(21))),
        [place(scopeA, minute(21))],
        'the look',
      );
    },
  },
];
