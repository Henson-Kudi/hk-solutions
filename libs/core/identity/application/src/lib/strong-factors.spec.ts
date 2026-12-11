import { FixedClock } from '@hk/platform/universal';
import { createInMemoryIdentityStore } from './in-memory';
import { createInMemoryAccessStore } from './in-memory-access';
import type { BusinessScope } from './ports';
import { createStrongFactors } from './strong-factors';

// Every id here is invented.

const SHOP: BusinessScope = {
  tenantId: '018f0000-0000-7000-8000-00000000f001',
  businessId: '018f0000-0000-7000-8000-00000000b001',
};
const ADA = '018f0000-0000-7000-8000-0000000000a1';
const BEN = '018f0000-0000-7000-8000-0000000000a2';
const NOW = '2026-12-12T10:00:00.000Z';

describe('strong factors (ADR 0094)', () => {
  let identity: ReturnType<typeof createInMemoryIdentityStore>;
  let access: ReturnType<typeof createInMemoryAccessStore>;
  let revoked: { userId: string; reason: string }[];
  let failures: { userId: string; reason: string }[];
  let failRevoke: boolean;

  const factors = () =>
    createStrongFactors({
      unitOfWork: identity.unitOfWork,
      accessUnitOfWork: access.unitOfWork,
      directory: access.directory,
      passkeys: identity.passkeys,
      authenticators: identity.authenticators,
      sessions: {
        revokeAllForUser: async (userId, _at, reason) => {
          if (failRevoke) throw new Error('the database is down');
          revoked.push({ userId, reason });
          return 1;
        },
      },
      clock: new FixedClock(NOW),
      onFailure: (fields) => failures.push(fields),
    });

  const mark = (userId: string, strongFactorRequired: boolean) =>
    access.unitOfWork.tenant(SHOP, () =>
      access.directory.set({
        userId,
        ...SHOP,
        active: true,
        strongFactorRequired,
      }),
    );

  const givePasskey = (userId: string) =>
    identity.unitOfWork.run(() =>
      identity.passkeys.create({
        id: `passkey-of-${userId}`,
        userId,
        credentialId: `credential-of-${userId}`,
        publicKey: 'public-key',
        signCount: 0,
        transports: ['internal'],
        multiDevice: true,
        backedUp: true,
        name: 'Phone',
        createdAt: NOW,
        lastUsedAt: null,
      }),
    );

  beforeEach(() => {
    identity = createInMemoryIdentityStore();
    access = createInMemoryAccessStore();
    revoked = [];
    failures = [];
    failRevoke = false;
  });

  it('holds back someone whose role requires one, until they have one', async () => {
    await mark(ADA, true);
    await mark(BEN, false);
    expect(await factors().isSetupOnly(ADA)).toBe(true);
    expect(await factors().isSetupOnly(BEN)).toBe(false);
    expect(await factors().isRequired(ADA)).toBe(true);

    await givePasskey(ADA);
    expect(await factors().isSetupOnly(ADA)).toBe(false);
    expect(await factors().factsFor(ADA)).toEqual({
      required: true,
      passkeys: 1,
      hasPasskey: true,
      hasAuthenticator: false,
    });
  });

  it('ends every session of people whose role changed', async () => {
    await factors().endAll([ADA, BEN, ADA]);
    expect(revoked).toEqual([
      { userId: ADA, reason: 'role_changed' },
      { userId: BEN, reason: 'role_changed' },
    ]);
  });

  it('ends the sessions only of holders of a newly marked role who have no strong factor', async () => {
    await givePasskey(BEN);
    await factors().endWhereNoStrongFactor([ADA, BEN]);
    expect(revoked).toEqual([
      { userId: ADA, reason: 'strong_factor_required' },
    ]);
  });

  it('reports sessions it could not end, and does not throw', async () => {
    failRevoke = true;
    await expect(factors().endAll([ADA])).resolves.toBeUndefined();
    await expect(
      factors().endWhereNoStrongFactor([BEN]),
    ).resolves.toBeUndefined();
    expect(failures).toEqual([
      { userId: ADA, reason: 'role_changed' },
      { userId: BEN, reason: 'strong_factor_required' },
    ]);
  });
});
