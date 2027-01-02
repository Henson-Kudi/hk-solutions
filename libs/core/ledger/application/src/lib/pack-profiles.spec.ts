import {
  TEST_CONVERSION_CLASSES,
  TEST_FUNCTIONAL_CURRENCY,
  TEST_POSTING_RULES,
  testIntent,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  DomainError,
  err,
  isDomainError,
  ok,
  type Result,
} from '@hk/platform/universal';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createTestChartReader,
} from './in-memory';
import { createLedger } from './ledger';
import { createPackLedgerProfiles } from './pack-profiles';
import type { Actor, BusinessScope } from './ports';

// Every name, amount and id in this file is invented.

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

type Rules = typeof TEST_POSTING_RULES;

const packs = {
  find: (code: string): Result<{ postingRules: { rules: Rules } }> =>
    code === 'XX'
      ? ok({ postingRules: { rules: TEST_POSTING_RULES } })
      : err(
          new DomainError('COUNTRY_NOT_SUPPORTED', 'Not served.', {
            kind: 'validation',
          }),
        ),
};

const profilesFor = (business: { country: string; currency: string }) =>
  createPackLedgerProfiles({
    business: { current: async () => business },
    packs,
  });

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    throw error;
  }
  return 'nothing was thrown';
};

describe('the ledger’s profile, from the country pack', () => {
  it('keeps the books in the business’s currency, by the pack’s rules', async () => {
    const profile = await profilesFor({
      country: 'XX',
      currency: 'XTS',
    }).current();
    expect(profile.functionalCurrency).toBe('XTS');
    expect(profile.rules).toEqual(TEST_POSTING_RULES);
  });

  it('has no lock date and does not move a posting out of a closed period', async () => {
    const profile = await profilesFor({
      country: 'XX',
      currency: 'XTS',
    }).current();
    expect(profile.lockDate).toBe(null);
    expect(profile.redirectClosedPeriods).toBe(false);
  });

  it('gives the ledger the pack’s rules for revaluing foreign money', async () => {
    const profile = await createPackLedgerProfiles({
      business: { current: async () => ({ country: 'XX', currency: 'XTS' }) },
      packs: {
        find: () =>
          ok({
            postingRules: { rules: TEST_POSTING_RULES },
            chart: { revaluation: TEST_CONVERSION_CLASSES },
          }),
      },
    }).current();
    expect(profile.revaluation).toEqual(TEST_CONVERSION_CLASSES);
  });

  it('leaves revaluation out for a pack that does not say how', async () => {
    const profile = await profilesFor({
      country: 'XX',
      currency: 'XTS',
    }).current();
    expect(profile.revaluation).toBeUndefined();
  });

  describe('who owns the business (ADR 0142)', () => {
    const withForms = (legalForm?: string) =>
      createPackLedgerProfiles({
        business: {
          current: async () => ({
            country: 'XX',
            currency: 'XTS',
            ...(legalForm === undefined ? {} : { legalForm }),
          }),
        },
        packs: {
          find: () =>
            ok({
              postingRules: { rules: TEST_POSTING_RULES },
              business: {
                legalForms: [
                  { key: 'sole_trader', ownership: 'sole' as const },
                  { key: 'company', ownership: 'company' as const },
                ],
              },
            }),
        },
      }).current();

    it('is what the pack says of the business’s legal form', async () => {
      expect((await withForms('sole_trader')).ownership).toBe('sole');
      expect((await withForms('company')).ownership).toBe('company');
    });

    it('is left out for a form the pack does not know, or no form', async () => {
      expect((await withForms('guild')).ownership).toBeUndefined();
      expect((await withForms()).ownership).toBeUndefined();
      expect(
        (await profilesFor({ country: 'XX', currency: 'XTS' }).current())
          .ownership,
      ).toBeUndefined();
    });
  });

  it('rejects, as the registry does, for a country that is not served', async () => {
    expect(
      await codeOf(() =>
        profilesFor({ country: 'ZZ', currency: 'XTS' }).current(),
      ),
    ).toBe('COUNTRY_NOT_SUPPORTED');
  });

  describe('given to the ledger', () => {
    const ledgerFor = (currency: string) => {
      const store = createInMemoryLedgerStore();
      return createLedger({
        ...store,
        chart: createTestChartReader(),
        profiles: profilesFor({ country: 'XX', currency }),
        gate: createFakeLedgerGate(),
        newId: sequentialIds(0x7),
      });
    };

    it('posts an event by the pack’s rules', async () => {
      const ledger = ledgerFor(TEST_FUNCTIONAL_CURRENCY);
      await ledger.openFiscalYear({
        scope: SHOP,
        actor: owner,
        startDate: '2026-01-01',
      });
      const posted = await ledger.postEvent({
        scope: SHOP,
        intent: testIntent(),
      });
      expect(posted.outcome).toBe('posted');
    });

    it('converts an event in another currency into the business’s own', async () => {
      // The books are in XXX; the sale is 100.00 XTS at 2 XXX for 1 XTS.
      const ledger = ledgerFor('XXX');
      await ledger.openFiscalYear({
        scope: SHOP,
        actor: owner,
        startDate: '2026-01-01',
      });
      const posted = await ledger.postEvent({
        scope: SHOP,
        intent: testIntent({ exchangeRate: '2' }),
      });
      if (posted.outcome !== 'posted') {
        throw new Error(`the event was not posted: ${posted.outcome}`);
      }
      // Debit and credit are in the business's currency: twice the sale.
      expect(
        posted.journal.lines.map((line) => `${line.debit} ${line.credit}`),
      ).toEqual(['200 0', '0 200']);
    });
  });
});
