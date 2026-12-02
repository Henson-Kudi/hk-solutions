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
  PriceBookStore,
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
