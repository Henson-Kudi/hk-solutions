import { TEST_PACK_COUNTRIES } from '@hk/core/tenancy/domain';
import {
  expectEqual,
  expectTrue,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import type {
  BusinessScope,
  RegistrationIndex,
  TenancyUnitOfWork,
} from './ports';

/**
 * What every registration index must do (ADR 0141): find a number held in
 * two accounts or more, and never one repeated within a single account.
 * Each adapter's test file runs these against itself. Every case starts
 * with an empty index.
 *
 * Every id and number here is invented.
 */
export interface RegistrationIndexSubject {
  registrationIndex: RegistrationIndex;
  unitOfWork: TenancyUnitOfWork;
}

type IndexCase = ConformanceCase<RegistrationIndexSubject>;

/** Two countries, as data: which ones does not matter here. */
const HOME = TEST_PACK_COUNTRIES[0] as string;
const ABROAD = TEST_PACK_COUNTRIES[1] as string;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const TENANT_1 = id(0xf101);
const TENANT_2 = id(0xf102);
const TENANT_3 = id(0xf103);
/** Two businesses of one account. */
const A: BusinessScope = { tenantId: TENANT_1, businessId: id(0xb101) };
const B: BusinessScope = { tenantId: TENANT_1, businessId: id(0xb102) };
/** Businesses of two other accounts. */
const C: BusinessScope = { tenantId: TENANT_2, businessId: id(0xb103) };
const D: BusinessScope = { tenantId: TENANT_3, businessId: id(0xb104) };

const save = (
  subject: RegistrationIndexSubject,
  scope: BusinessScope,
  numbers: Record<string, string>,
  country = HOME,
) =>
  subject.unitOfWork.tenant(scope, () =>
    subject.registrationIndex.replace({
      country,
      numbers: Object.entries(numbers).map(([field, value]) => ({
        field,
        value,
      })),
    }),
  );

const shared = (subject: RegistrationIndexSubject) =>
  subject.unitOfWork.system(() => subject.registrationIndex.shared());

export const registrationIndexConformance: readonly IndexCase[] = [
  {
    name: 'finds a number held in two accounts, with every business holding it',
    run: async (subject) => {
      await save(subject, A, { niu: 'M012345678901A', rccm: 'RC/DLA/1' });
      await save(subject, C, { niu: 'M012345678901A' });
      await save(subject, D, { niu: 'M999999999999Z' });
      expectEqual(
        await shared(subject),
        [{ country: HOME, field: 'niu', businesses: [A, C] }],
        'the shared number only',
      );
    },
  },
  {
    name: 'leaves out a number repeated within one account only',
    run: async (subject) => {
      await save(subject, A, { niu: 'M012345678901A' });
      await save(subject, B, { niu: 'M012345678901A' });
      expectEqual(await shared(subject), [], 'one account');
      await save(subject, C, { niu: 'M012345678901A' });
      expectEqual(
        await shared(subject),
        [{ country: HOME, field: 'niu', businesses: [A, B, C] }],
        'then a second account',
      );
    },
  },
  {
    name: 'compares a number only with the same field of the same country',
    run: async (subject) => {
      await save(subject, A, { niu: '100000000000003' });
      await save(subject, C, { rccm: '100000000000003' });
      await save(subject, D, { trn: '100000000000003' }, ABROAD);
      expectEqual(await shared(subject), [], 'no two alike');
    },
  },
  {
    name: 'replaces what a business held, and forgets a number taken away',
    run: async (subject) => {
      await save(subject, A, { niu: 'M012345678901A' });
      await save(subject, C, { niu: 'M012345678901A' });
      await save(subject, C, { niu: 'M111111111111B' });
      expectEqual(await shared(subject), [], 'changed');
      await save(subject, A, { niu: 'M111111111111B' });
      expectEqual(
        (await shared(subject)).map((line) => line.businesses),
        [[A, C]],
        'changed to the same',
      );
      await save(subject, A, {});
      expectEqual(await shared(subject), [], 'taken away');
    },
  },
  {
    name: 'writes only inside a business, and reads only outside any',
    run: async (subject) => {
      const refused = async (action: () => Promise<unknown>) => {
        try {
          await action();
          return false;
        } catch (error) {
          return isDomainError(error);
        }
      };
      expectTrue(
        await refused(() =>
          subject.unitOfWork.system(() =>
            subject.registrationIndex.replace({ country: HOME, numbers: [] }),
          ),
        ),
        'a write outside any business',
      );
      expectTrue(
        await refused(() =>
          subject.unitOfWork.tenant(A, () =>
            subject.registrationIndex.shared(),
          ),
        ),
        'a read inside a business',
      );
    },
  },
  {
    name: 'is undone with the business it was written with',
    run: async (subject) => {
      await save(subject, C, { niu: 'M012345678901A' });
      try {
        await subject.unitOfWork.tenant(A, async () => {
          await subject.registrationIndex.replace({
            country: HOME,
            numbers: [{ field: 'niu', value: 'M012345678901A' }],
          });
          throw new Error('the business could not be saved');
        });
      } catch {
        // Expected: the unit of work failed.
      }
      expectEqual(await shared(subject), [], 'nothing left');
    },
  },
];
