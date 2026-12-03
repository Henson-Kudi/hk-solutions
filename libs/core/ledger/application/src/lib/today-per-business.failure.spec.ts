import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
} from '@hk/core/accounts/domain';
import {
  LEDGER_ERRORS,
  TEST_CONTACT_IDS,
  testIntent,
  testJournalDraft,
} from '@hk/core/ledger/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { DomainError, isDomainError } from '@hk/platform/universal';
import { createAccountLedger } from './account-ledger';
import { createContactLedger } from './contact-ledger';
import {
  createFakeLedgerGate,
  createInMemoryLedgerStore,
  createTestChartReader,
  createTestLedgerProfiles,
} from './in-memory';
import { createLedger } from './ledger';
import { createOpeningBalances } from './opening-balances';
import type { Actor, BusinessScope, LedgerUnitOfWork, Today } from './ports';

/**
 * ⚑ The ledger's `today`, answered for each business (ADR 0059). One
 * ledger serves every business, and a business's date depends on its time
 * zone, so `today` is asked inside the unit of work and may answer with a
 * promise.
 *
 * Written before the code, and merged marked `it.failing`: the
 * implementation PR turns each into `it` and changes nothing else here.
 * The test at the end says what stays as it was.
 *
 * The moment is half past ten at night on 31 December 2026, in UTC. In
 * Douala it is still the 31st; in Dubai it is already 1 January 2027. A
 * posting opens fiscal years up to the one after today's (ADR 0053): 2027
 * for the shop in Douala, 2028 for the one in Dubai.
 *
 * Every name, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const DOUALA: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DUBAI: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb002) };
/** A scope whose business tenancy does not know. */
const NOWHERE: BusinessScope = { tenantId: id(0xf003), businessId: id(0xb003) };

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };

const Y2026 = '2026-01-01 to 2026-12-31';
const Y2027 = '2027-01-01 to 2027-12-31';
const Y2028 = '2028-01-01 to 2028-12-31';

const world = async (options: { plain?: boolean } = {}) => {
  const store = createInMemoryLedgerStore();
  /** The business the unit of work is open for, as tenancy's storage knows it. */
  let where: BusinessScope | null = null;
  const unitOfWork: LedgerUnitOfWork = {
    tenant: (scope, action) =>
      store.unitOfWork.tenant(scope, async () => {
        const before = where;
        where = scope;
        try {
          return await action();
        } finally {
          where = before;
        }
      }),
  };
  /** As core/tenancy answers: from the business the unit of work is open for. */
  const perBusiness: Today = async () => {
    const business = where;
    if (!business) throw new Error('today was asked outside a unit of work');
    await Promise.resolve();
    if (business.businessId === NOWHERE.businessId) {
      throw new DomainError(
        'TEST_BUSINESS_NOT_FOUND',
        'The business was not found.',
        { kind: 'not-found' },
      );
    }
    return business.businessId === DUBAI.businessId
      ? '2027-01-01'
      : '2026-12-31';
  };
  const today: Today = options.plain ? () => '2026-12-31' : perBusiness;

  const parts = {
    ledger: store.ledger,
    unitOfWork,
    chart: createTestChartReader(),
    profiles: createTestLedgerProfiles(),
    gate: createFakeLedgerGate(),
    newId: sequentialIds(0x7),
  };
  // The year is opened by a ledger that is told no date: it needs none.
  const setUp = createLedger(parts);
  for (const scope of [DOUALA, DUBAI, NOWHERE]) {
    await setUp.openFiscalYear({
      scope,
      actor: owner,
      startDate: '2026-01-01',
    });
  }
  const ledger = createLedger({ ...parts, today });
  const opening = createOpeningBalances({ ...parts, today });
  const forContacts = createContactLedger({ ...parts, today });
  const forChart = createAccountLedger({ ...parts, today });

  const inside = <T>(scope: BusinessScope, action: () => Promise<T>) =>
    unitOfWork.tenant(scope, action);
  const years = (scope: BusinessScope) =>
    inside(scope, async () =>
      (await store.ledger.listFiscalYears())
        .map((year) => `${year.startDate} to ${year.endDate}`)
        .sort(),
    );
  /** The journals of a business: type and date, in the order posted. */
  const journals = (scope: BusinessScope) =>
    inside(scope, async () => [
      ...new Set(
        (
          await store.ledger.listLines({ from: '2026-01-01', to: '2029-12-31' })
        ).map((line) => `${line.journalType} ${line.postingDate}`),
      ),
    ]);
  const postManual = (
    scope: BusinessScope,
    postingDate: string,
    requestId = `request-${postingDate}`,
  ) => {
    const draft = testJournalDraft();
    return ledger.postManualJournal({
      scope,
      actor: owner,
      requestId,
      journal: {
        journalType: 'GENERAL',
        postingDate,
        currency: draft.currency,
        exchangeRate: draft.exchangeRate,
        lines: draft.lines,
      },
    });
  };
  return {
    ledger,
    opening,
    forContacts,
    forChart,
    inside,
    years,
    journals,
    postManual,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('one ledger for businesses in two time zones', () => {
  it.failing(
    'opens the years a journal entered by hand needs, up to the one after each business’s own today',
    async () => {
      const made = await world();
      // 2028 is the year after today's in Dubai, and two years on in Douala.
      const posted = await made.postManual(DUBAI, '2028-01-05');
      expect(posted.journal.postingDate).toBe('2028-01-05');
      expect(await made.years(DUBAI)).toEqual([Y2026, Y2027, Y2028]);

      expect(await errorOf(() => made.postManual(DOUALA, '2028-01-05'))).toBe(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
      );
      expect(await made.years(DOUALA)).toEqual([Y2026]);
      // 2027 is the year after today's in Douala.
      await made.postManual(DOUALA, '2027-06-01');
      expect(await made.years(DOUALA)).toEqual([Y2026, Y2027]);
    },
  );

  it.failing('does the same for an event', async () => {
    const made = await world();
    const event = (scope: BusinessScope) =>
      made.ledger.postEvent({
        scope,
        intent: testIntent({ documentDate: '2028-01-05' }),
      });
    expect((await event(DUBAI)).outcome).toBe('posted');
    expect(await made.years(DUBAI)).toEqual([Y2026, Y2027, Y2028]);
    expect(await event(DOUALA)).toMatchObject({
      outcome: 'exception',
      reason: 'period_missing',
    });
    expect(await made.years(DOUALA)).toEqual([Y2026]);
  });

  it.failing('does the same for a reversal', async () => {
    const made = await world();
    const reverse = async (scope: BusinessScope) => {
      const { journal } = await made.postManual(scope, '2026-03-15');
      return made.ledger.reverseJournal({
        scope,
        actor: owner,
        journalId: journal.id,
        postingDate: '2028-01-05',
        requestId: 'reverse-1',
      });
    };
    expect((await reverse(DUBAI)).journal.postingDate).toBe('2028-01-05');
    expect(await errorOf(() => reverse(DOUALA))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
    expect(await made.years(DOUALA)).toEqual([Y2026]);
  });

  it.failing('does the same for opening balances', async () => {
    const made = await world();
    const post = (scope: BusinessScope) =>
      made.opening.postOpeningBalances({
        scope,
        actor: owner,
        asOf: '2028-01-05',
        lines: [
          {
            accountId: IDS.bank,
            debit: '500.00',
            credit: '0',
            branchId: TEST_BRANCH_1,
          },
          {
            accountId: IDS.retained,
            debit: '0',
            credit: '500.00',
            branchId: TEST_BRANCH_1,
          },
        ],
        difference: null,
        replaces: null,
      });
    expect((await post(DUBAI)).journal.postingDate).toBe('2028-01-05');
    expect(await errorOf(() => post(DOUALA))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
    expect(await made.years(DOUALA)).toEqual([Y2026]);
  });

  it.failing(
    'dates a contact’s opening balance on the business’s own today',
    async () => {
      const made = await world();
      const post = (scope: BusinessScope) =>
        made.inside(scope, () =>
          made.forContacts.postOpeningBalance({
            contactId: TEST_CONTACT_IDS.customer,
            kind: 'customer',
            collectiveAccountId: null,
            amount: '150.00',
            side: 'owed_to_us',
            offsetAccountId: IDS.retained,
            branchId: TEST_BRANCH_1,
          }),
        );
      await post(DUBAI);
      await post(DOUALA);
      // The 1st of January in Dubai, whose year it opens; still the 31st in Douala.
      expect(await made.journals(DUBAI)).toEqual(['OPENING 2027-01-01']);
      expect(await made.years(DUBAI)).toEqual([Y2026, Y2027]);
      expect(await made.journals(DOUALA)).toEqual(['OPENING 2026-12-31']);
      expect(await made.years(DOUALA)).toEqual([Y2026]);
    },
  );

  it.failing(
    'dates a balance moved between accounts on the business’s own today',
    async () => {
      const made = await world();
      const move = async (scope: BusinessScope) => {
        await made.postManual(scope, '2026-03-15');
        await made.inside(scope, () =>
          made.forChart.reclassBalance({
            fromAccountId: IDS.sales,
            toAccountId: IDS.rent,
            actorUserId: owner.userId,
            idempotencyKey: 'core:account:test:takeover',
          }),
        );
        return made.journals(scope);
      };
      expect(await move(DUBAI)).toContain('GENERAL 2027-01-01');
      expect(await made.years(DUBAI)).toEqual([Y2026, Y2027]);
      expect(await move(DOUALA)).toContain('GENERAL 2026-12-31');
      expect(await made.years(DOUALA)).toEqual([Y2026]);
    },
  );

  it.failing(
    'refuses the posting, and stores nothing, when today cannot be told',
    async () => {
      const made = await world();
      expect(await errorOf(() => made.postManual(NOWHERE, '2026-03-15'))).toBe(
        'TEST_BUSINESS_NOT_FOUND',
      );
      expect(await made.journals(NOWHERE)).toEqual([]);
      expect(await made.years(NOWHERE)).toEqual([Y2026]);
      // The other businesses are not touched by it.
      expect(
        (await made.postManual(DUBAI, '2026-03-15')).journal.postingDate,
      ).toBe('2026-03-15');
    },
  );
});

describe('what stays as it was', () => {
  it('a today that answers at once, the same for every business', async () => {
    const made = await world({ plain: true });
    await made.postManual(DUBAI, '2027-06-01');
    expect(await made.years(DUBAI)).toEqual([Y2026, Y2027]);
    expect(await errorOf(() => made.postManual(DUBAI, '2028-01-05'))).toBe(
      LEDGER_ERRORS.PERIOD_NOT_FOUND,
    );
  });
});
