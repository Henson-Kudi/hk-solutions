import { CONTACT_ERRORS } from '@hk/core/contacts/domain';
import { DomainError, isDomainError } from '@hk/platform/universal';
import { CONTACT_USE_CASES, createContacts } from './contacts';
import {
  createFakeContactLedger,
  createFakeContactsGate,
  createFixedContactProfiles,
  createInMemoryContactsStore,
  createRecordingContactsAudit,
  createTestContactChart,
  createTestContactUsage,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * FAILURE-PATH TESTS FOR RECORDING A CONTACT'S OPENING BALANCE (ADR 0035).
 * They were written, reviewed and merged before the implementation, marked
 * `it.failing`. When the implementation lands, `it.failing` becomes `it`
 * and nothing else in a test changes. If a test looks wrong, stop and raise
 * it. Do not edit it to make the code pass.
 *
 * Every name, number, amount and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const T0 = '2026-03-01T09:00:00Z';
const BRANCH = id(0xbb01);
const CAPITAL = id(0x32);
const GROUP = id(0x4112);
const KEMI = id(0xc1);
const BISI = id(0xc2);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'contacts:view',
    'contacts:create',
    'contacts:update',
    'contacts:configure',
    'contacts:opening_balance',
  ],
};
const cashier: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['contacts:view', 'contacts:create'],
};

const world = async (options: { withLedger?: boolean } = {}) => {
  const store = createInMemoryContactsStore();
  const audit = createRecordingContactsAudit();
  const ledger = createFakeContactLedger();
  const service = createContacts({
    ...store,
    profiles: createFixedContactProfiles(),
    chart: createTestContactChart({
      accounts: {
        [GROUP]: {
          exists: true,
          postable: true,
          sameTypeAsRole: true,
          branchOwned: false,
        },
      },
    }),
    usage: createTestContactUsage(),
    gate: createFakeContactsGate(),
    audit,
    ...(options.withLedger === false ? {} : { ledger }),
  });
  await service.createContact({
    scope: SHOP,
    actor: owner,
    contactId: KEMI,
    fields: { name: 'Kemi Stores', roles: ['customer', 'supplier'] },
    occurredAt: T0,
  });
  await service.createContact({
    scope: SHOP,
    actor: owner,
    contactId: BISI,
    fields: { name: 'Bisi Trading', roles: ['customer'] },
    occurredAt: T0,
  });
  audit.events.length = 0;
  const record = (
    overrides: Partial<Parameters<typeof service.recordOpeningBalance>[0]> = {},
  ) =>
    service.recordOpeningBalance({
      scope: SHOP,
      actor: accountant,
      contactId: KEMI,
      role: 'customer',
      amount: '150000',
      side: 'owed_to_us',
      offsetAccountId: CAPITAL,
      branchId: BRANCH,
      ...overrides,
    });
  return { store, audit, ledger, service, record };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('recording a contact’s opening balance', () => {
  it('needs the server: it posts to the books', () => {
    expect(CONTACT_USE_CASES.recordOpeningBalance.offline).toBe(false);
  });

  it.failing(
    'asks the books to post it to the contact’s account for the role, with what the business chose',
    async () => {
      const made = await world();
      expect(await made.record({ asOf: '2026-02-28' })).toEqual({
        journalNumber: 'OPENING-000001',
        replayed: false,
      });
      expect(made.ledger.requests).toEqual([
        {
          contactId: KEMI,
          kind: 'customer',
          collectiveAccountId: null,
          amount: '150000',
          side: 'owed_to_us',
          offsetAccountId: CAPITAL,
          branchId: BRANCH,
          asOf: '2026-02-28',
        },
      ]);
    },
  );

  it.failing(
    'uses the collective account the contact’s role sits under',
    async () => {
      const made = await world();
      await made.service.setCollectiveAccount({
        scope: SHOP,
        actor: owner,
        contactId: KEMI,
        role: 'customer',
        collectiveAccountId: GROUP,
      });
      await made.record();
      expect(made.ledger.requests[0]?.collectiveAccountId).toBe(GROUP);
    },
  );

  it.failing(
    'records which journal in the audit trail, never the amount',
    async () => {
      const made = await world();
      await made.record();
      expect(made.audit.events).toEqual([
        {
          scope: SHOP,
          actorUserId: accountant.userId,
          action: 'create',
          entityType: 'core.contact_opening',
          entityId: KEMI,
          details: {
            role: 'customer',
            side: 'owed_to_us',
            journalNumber: 'OPENING-000001',
          },
        },
      ]);
      expect(JSON.stringify(made.audit.events)).not.toContain('150000');
    },
  );

  it.failing(
    'asked again for the same balance, says so and records nothing more',
    async () => {
      const made = await world();
      await made.record();
      expect(await made.record()).toEqual({
        journalNumber: 'OPENING-000001',
        replayed: true,
      });
      expect(made.audit.events).toHaveLength(1);
    },
  );

  it.failing(
    'is refused to whoever may not record opening balances, and asks nothing of the books',
    async () => {
      const made = await world();
      expect(await errorOf(() => made.record({ actor: cashier }))).toBe(
        CONTACT_ERRORS.ACCESS_DENIED,
      );
      expect(made.ledger.requests).toEqual([]);
    },
  );

  it.failing('is refused for a contact that does not exist', async () => {
    const made = await world();
    expect(await errorOf(() => made.record({ contactId: id(0xc9) }))).toBe(
      CONTACT_ERRORS.CONTACT_NOT_FOUND,
    );
    expect(made.ledger.requests).toEqual([]);
  });

  it.failing('is refused for an archived contact', async () => {
    const made = await world();
    await made.service.archiveContact({
      scope: SHOP,
      actor: owner,
      contactId: BISI,
    });
    expect(await errorOf(() => made.record({ contactId: BISI }))).toBe(
      CONTACT_ERRORS.ARCHIVED,
    );
    expect(made.ledger.requests).toEqual([]);
  });

  it.failing('is refused for a role the contact does not hold', async () => {
    const made = await world();
    expect(
      await errorOf(() =>
        made.record({ contactId: BISI, role: 'supplier', side: 'owed_by_us' }),
      ),
    ).toBe(CONTACT_ERRORS.ROLE_NOT_HELD);
    expect(made.ledger.requests).toEqual([]);
  });

  it.failing(
    'is refused for a role the contact no longer holds, though its account stays',
    async () => {
      const made = await world();
      await made.service.updateContact({
        scope: SHOP,
        actor: owner,
        contactId: KEMI,
        changes: { roles: ['customer'] },
        occurredAt: '2026-03-02T09:00:00Z',
      });
      expect(
        await errorOf(() =>
          made.record({ role: 'supplier', side: 'owed_by_us' }),
        ),
      ).toBe(CONTACT_ERRORS.ROLE_NOT_HELD);
      expect(made.ledger.requests).toEqual([]);
    },
  );

  it.failing(
    'is refused when the business’s books are not connected',
    async () => {
      const made = await world({ withLedger: false });
      expect(await errorOf(() => made.record())).toBe(
        CONTACT_ERRORS.LEDGER_NOT_CONFIGURED,
      );
    },
  );

  it.failing(
    'refused by the books, passes their refusal on and records nothing',
    async () => {
      const made = await world();
      made.ledger.refuseWith(
        new DomainError('LEDGER_OPENING_INVALID', 'refused', {
          kind: 'validation',
        }),
      );
      expect(await errorOf(() => made.record())).toBe('LEDGER_OPENING_INVALID');
      expect(made.audit.events).toEqual([]);
    },
  );
});
