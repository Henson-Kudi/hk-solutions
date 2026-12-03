import type { PriceBook } from '@hk/core/billing/domain';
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
  StoredCharge,
  StoredSubscription,
  SubscriptionRepository,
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
        charges.saveCharge({
          ...charge(1).charge,
          status: 'PAID',
          paidAt: '2026-04-05T08:00:00.000Z',
          // Not saved: an issued amount never changes.
          amount: '1',
          due: '1',
        }),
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
        await charges.saveCharge({ ...charge(1).charge, status: 'CANCELLED' });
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
        await charges.saveCharge({ ...addition.charge, status: 'CANCELLED' });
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
