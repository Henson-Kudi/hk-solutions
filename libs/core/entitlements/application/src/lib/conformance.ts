import { ENTITLEMENT_ERRORS, type Claim } from '@hk/core/entitlements/domain';
import {
  expectDomainError,
  expectEqual,
  sequentialIds,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import { DomainError } from '@hk/platform/universal';
import { createEntitlements } from './entitlements';
import { createFixedEntitlementsClock } from './in-memory';
import type {
  BusinessScope,
  ClaimRepository,
  EntitlementsUnitOfWork,
  PolicyStore,
} from './ports';

/**
 * What every storage of entitlements must do, including keeping
 * businesses apart. Each case starts with empty storage. Every id here is
 * invented.
 */
export interface EntitlementsStorageSubject {
  claims: ClaimRepository;
  policies: PolicyStore;
  unitOfWork: EntitlementsUnitOfWork;
}

type EntitlementsCase = ConformanceCase<EntitlementsStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const A: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const B: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const claim = (n: number, overrides: Partial<Claim> = {}): Claim => ({
  id: id(0xc100 + n),
  product: 'sales',
  source: 'SUBSCRIPTION',
  included: { users: 5 },
  startsAt: `2026-03-0${n}T00:00:00.000Z`,
  endsAt: '2026-04-01T00:00:00.000Z',
  reason: null,
  grantedBy: null,
  revokedAt: null,
  revokedBy: null,
  ...overrides,
});

const inA = <T>(
  subject: EntitlementsStorageSubject,
  action: () => Promise<T>,
) => subject.unitOfWork.tenant(A, action);

export const claimRepositoryConformance: readonly EntitlementsCase[] = [
  {
    name: 'stores claims and lists them oldest first, and finds one by id or as a product’s subscription',
    run: async (subject) => {
      const grant = claim(1, {
        source: 'GRANT',
        reason: 'Pilot customer',
        grantedBy: id(0x5a1),
        included: {},
      });
      const subscription = claim(2);
      const trial = claim(3, { source: 'TRIAL', product: 'inventory' });
      await inA(subject, async () => {
        for (const each of [trial, subscription, grant])
          await subject.claims.insertClaim(each);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.claims.listClaims(),
          [grant, subscription, trial],
          'listed',
        );
        expectEqual(await subject.claims.findClaim(trial.id), trial, 'found');
        expectEqual(await subject.claims.findClaim(id(0xc199)), null, 'none');
        expectEqual(
          await subject.claims.findSubscriptionClaim('sales'),
          subscription,
          'subscription',
        );
        expectEqual(
          await subject.claims.findSubscriptionClaim('inventory'),
          null,
          'a trial is not one',
        );
      });
    },
  },
  {
    name: 'gives a product one trial, ever, and one subscription claim; grants as many as given',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.claims.insertClaim(claim(1, { source: 'TRIAL' }));
        await subject.claims.insertClaim(claim(2));
        await subject.claims.revokeClaim(
          claim(1).id,
          '2026-03-05T00:00:00.000Z',
          null,
        );
      });
      // Even a trial taken back was the product's one trial.
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.claims.insertClaim(claim(3, { source: 'TRIAL' })),
          ),
        ENTITLEMENT_ERRORS.TRIAL_ALREADY_USED,
      );
      await expectDomainError(
        () => inA(subject, () => subject.claims.insertClaim(claim(4))),
        ENTITLEMENT_ERRORS.FIELD_INVALID,
      );
      await inA(subject, async () => {
        await subject.claims.insertClaim(
          claim(5, {
            source: 'GRANT',
            reason: 'Pilot customer',
            grantedBy: id(0x5a1),
          }),
        );
        await subject.claims.insertClaim(
          claim(6, {
            source: 'GRANT',
            reason: 'Outage credit',
            grantedBy: id(0x5a1),
          }),
        );
        // Another product has its own trial.
        await subject.claims.insertClaim(
          claim(7, { source: 'TRIAL', product: 'inventory' }),
        );
      });
    },
  },
  {
    name: 'changes a claim’s terms, and takes it back once, keeping who and when',
    run: async (subject) => {
      await inA(subject, () => subject.claims.insertClaim(claim(1)));
      await inA(subject, () =>
        subject.claims.updateClaimTerms(claim(1).id, {
          included: { users: 8, warehouses: 2 },
          startsAt: '2026-04-01T00:00:00.000Z',
          endsAt: '2026-05-01T00:00:00.000Z',
        }),
      );
      await inA(subject, async () => {
        await subject.claims.revokeClaim(
          claim(1).id,
          '2026-04-10T00:00:00.000Z',
          id(0x5a1),
        );
        await subject.claims.revokeClaim(
          claim(1).id,
          '2026-04-11T00:00:00.000Z',
          id(0x5a2),
        );
      });
      expectEqual(
        await inA(subject, () => subject.claims.findClaim(claim(1).id)),
        claim(1, {
          included: { users: 8, warehouses: 2 },
          startsAt: '2026-04-01T00:00:00.000Z',
          endsAt: '2026-05-01T00:00:00.000Z',
          revokedAt: '2026-04-10T00:00:00.000Z',
          revokedBy: id(0x5a1),
        }),
        'changed and revoked',
      );
    },
  },
  {
    name: 'forgets what a failed unit of work wrote',
    run: async (subject) => {
      await expectDomainError(
        () =>
          inA(subject, async () => {
            await subject.claims.insertClaim(claim(1));
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(
        await inA(subject, () => subject.claims.listClaims()),
        [],
        'gone',
      );
    },
  },
  {
    name: 'one business never sees or changes another’s claims',
    run: async (subject) => {
      await inA(subject, () => subject.claims.insertClaim(claim(1)));
      await subject.unitOfWork.tenant(B, async () => {
        expectEqual(await subject.claims.listClaims(), [], 'none');
        expectEqual(
          await subject.claims.findClaim(claim(1).id),
          null,
          'hidden',
        );
        await subject.claims.revokeClaim(
          claim(1).id,
          '2026-03-05T00:00:00.000Z',
          null,
        );
        await subject.claims.updateClaimTerms(claim(1).id, {
          included: {},
          startsAt: '2026-01-01T00:00:00.000Z',
          endsAt: '2026-01-02T00:00:00.000Z',
        });
        // Its own subscription to the same product, and its own trial.
        await subject.claims.insertClaim(claim(1, { id: id(0xc201) }));
        await subject.claims.insertClaim(
          claim(2, { id: id(0xc202), source: 'TRIAL' }),
        );
      });
      expectEqual(
        await inA(subject, () => subject.claims.findClaim(claim(1).id)),
        claim(1),
        'untouched',
      );
    },
  },
];

/**
 * The policy inside a business's unit of work (ADR 0056). Apart from
 * policyStoreConformance until every storage passes it.
 */
export const policyInsideABusinessConformance: readonly EntitlementsCase[] = [
  {
    name: 'the policy is read inside a business’s unit of work as it is outside one, and saved only outside',
    run: async ({ policies, unitOfWork }) => {
      expectEqual(
        await unitOfWork.tenant(A, () => policies.getPolicy()),
        null,
        'none yet',
      );
      const saved = await unitOfWork.system(() =>
        policies.savePolicy({ graceDays: 14, readOnlyDays: 60 }, 0),
      );
      expectEqual(
        await unitOfWork.tenant(A, () => policies.getPolicy()),
        saved,
        'inside a business',
      );
      expectEqual(
        await unitOfWork.system(() => policies.getPolicy()),
        saved,
        'outside any business',
      );
      // Saving stays HK's own act, outside any business.
      await expectDomainError(
        () =>
          unitOfWork.tenant(A, () =>
            policies.savePolicy({ graceDays: 3, readOnlyDays: 90 }, 1),
          ),
        'TRANSACTION_MISSING',
      );
      expectEqual(
        await unitOfWork.system(() => policies.getPolicy()),
        saved,
        'unchanged',
      );
    },
  },
];

export const policyStoreConformance: readonly EntitlementsCase[] = [
  {
    name: 'has no policy until one is saved, then keeps it at version 1, then 2',
    run: async (subject) => {
      const system = subject.unitOfWork.system;
      expectEqual(
        await system(() => subject.policies.getPolicy()),
        null,
        'none',
      );
      expectEqual(
        await system(() =>
          subject.policies.savePolicy({ graceDays: 14, readOnlyDays: 60 }, 0),
        ),
        { policy: { graceDays: 14, readOnlyDays: 60 }, version: 1 },
        'first',
      );
      expectEqual(
        await system(() =>
          subject.policies.savePolicy({ graceDays: 3, readOnlyDays: 90 }, 1),
        ),
        { policy: { graceDays: 3, readOnlyDays: 90 }, version: 2 },
        'second',
      );
      expectEqual(
        await system(() => subject.policies.getPolicy()),
        { policy: { graceDays: 3, readOnlyDays: 90 }, version: 2 },
        'read',
      );
    },
  },
  {
    name: 'refuses a save from a version that is not the stored one',
    run: async (subject) => {
      const system = subject.unitOfWork.system;
      await system(() =>
        subject.policies.savePolicy({ graceDays: 14, readOnlyDays: 60 }, 0),
      );
      for (const version of [0, 2]) {
        await expectDomainError(
          () =>
            system(() =>
              subject.policies.savePolicy(
                { graceDays: 1, readOnlyDays: 1 },
                version,
              ),
            ),
          ENTITLEMENT_ERRORS.CHANGED_MEANWHILE,
        );
      }
    },
  },
];

/**
 * What a device asks of entitlements, after the server set them. Run on
 * every storage, it must give ENTITLEMENTS_PARITY_TRANSCRIPT.
 */
export const runEntitlementsParityScenario = async (
  subject: EntitlementsStorageSubject,
): Promise<string[]> => {
  const clock = createFixedEntitlementsClock('2026-03-15T09:00:00.000Z');
  const service = createEntitlements({
    ...subject,
    clock,
    newId: sequentialIds(0x9),
  });
  await service.setSubscription({
    scope: A,
    items: [
      {
        product: 'core',
        included: { users: 3 },
        startsAt: '2026-03-01T00:00:00.000Z',
        endsAt: '2026-04-01T00:00:00.000Z',
      },
      {
        product: 'sales',
        included: {},
        startsAt: '2026-03-01T00:00:00.000Z',
        endsAt: '2026-04-01T00:00:00.000Z',
      },
    ],
  });
  await service.startTrial({
    scope: A,
    product: 'inventory',
    days: 14,
    included: { warehouses: 1 },
  });
  const lines: string[] = [];
  const snapshot = async (label: string) => {
    const entitlements = await service.entitlements({ scope: A });
    lines.push(
      `${label}: ${entitlements.map((each) => `${each.product}=${each.standing}`).join(' ')}`,
    );
  };
  await snapshot('now');
  lines.push(
    `users 4 of ${(await service.usage({ scope: A, meter: 'users', used: 4 })).included}: extra ${(await service.usage({ scope: A, meter: 'users', used: 4 })).extra}`,
  );
  clock.set('2026-04-03T09:00:00.000Z');
  await snapshot('after the period');
  clock.set('2026-04-20T09:00:00.000Z');
  await snapshot('after the grace');
  const write = await service
    .assertAccess({ scope: A, product: 'sales', mode: 'write' })
    .then(() => 'allowed')
    .catch((error: { code?: string }) => error.code ?? 'failed');
  const read = await service
    .assertAccess({ scope: A, product: 'sales', mode: 'read' })
    .then(() => 'allowed')
    .catch((error: { code?: string }) => error.code ?? 'failed');
  lines.push(`sales: read ${read}, write ${write}`);
  return lines;
};

export const ENTITLEMENTS_PARITY_TRANSCRIPT: readonly string[] = [
  'now: core=ACTIVE inventory=TRIAL sales=ACTIVE',
  'users 4 of 3: extra 1',
  // The trial ended on 29 March and its 7 days of grace on 5 April.
  'after the period: core=ACTIVE inventory=OVERDUE sales=OVERDUE',
  'after the grace: core=ACTIVE inventory=READ_ONLY sales=READ_ONLY',
  'sales: read allowed, write PRODUCT_READ_ONLY',
];
