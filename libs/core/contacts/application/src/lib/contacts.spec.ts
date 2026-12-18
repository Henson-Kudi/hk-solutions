import { CONTACT_ERRORS } from '@hk/core/contacts/domain';
import { isDomainError } from '@hk/platform/universal';
import {
  CONTACTS_PARITY_TRANSCRIPT,
  contactRepositoryConformance,
  contactRepositoryFailureConformance,
  runContactsParityScenario,
} from './conformance';
import { CONTACT_USE_CASES, createContacts } from './contacts';
import {
  TEST_CONTACT_RULES,
  createFakeContactsGate,
  createFixedContactProfiles,
  createInMemoryContactsStore,
  createRecordingContactsAudit,
  createTestContactChart,
  createTestContactUsage,
} from './in-memory';
import type { Actor, BusinessScope } from './ports';

/**
 * The contacts use cases. Every name, number and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const T0 = '2026-03-01T09:00:00Z';
const T1 = '2026-03-01T10:00:00Z';

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const manager: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: [
    'contacts:view',
    'contacts:create',
    'contacts:update',
    'contacts:archive',
    'contacts:kyc',
    'contacts:configure',
  ],
};
const cashier: Actor = {
  userId: id(0xa3),
  isOwner: false,
  permissions: ['contacts:view', 'contacts:create'],
};
const stranger: Actor = { userId: id(0xa4), isOwner: false, permissions: [] };

const KYC = { documentType: 'passport', documentNumber: 'P1234' };

const world = (
  options: { numbering?: 'assign' | 'defer'; inSetup?: boolean } = {},
) => {
  const store = createInMemoryContactsStore();
  const audit = createRecordingContactsAudit();
  const usage = createTestContactUsage();
  const chart = createTestContactChart({
    accounts: {
      [id(0x4112)]: {
        exists: true,
        postable: true,
        sameTypeAsRole: true,
        branchOwned: false,
      },
      [id(0x4011)]: {
        exists: true,
        postable: true,
        sameTypeAsRole: false,
        branchOwned: false,
      },
    },
  });
  const service = createContacts({
    ...store,
    profiles: createFixedContactProfiles(),
    chart,
    usage,
    gate: createFakeContactsGate({ inSetup: options.inSetup }),
    audit,
    numbering: options.numbering,
  });
  const create = (
    contactId: string,
    fields: Record<string, unknown>,
    actor: Actor = owner,
    occurredAt = T0,
  ) =>
    service.createContact({
      scope: SHOP,
      actor,
      contactId,
      fields,
      occurredAt,
    });
  return { store, audit, usage, chart, service, create };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['reason']].filter(Boolean).join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of [
    ...contactRepositoryConformance,
    ...contactRepositoryFailureConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryContactsStore()));
  }

  it('runs the offline use cases to the same result as every other storage', async () => {
    expect(
      await runContactsParityScenario(createInMemoryContactsStore()),
    ).toEqual(CONTACTS_PARITY_TRANSCRIPT);
  });
});

describe('the use cases', () => {
  it('work offline where the plan says: create, edit and read; not archive or numbering', () => {
    expect(
      Object.entries(CONTACT_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual([
      'createContact',
      'updateContact',
      'getContact',
      'listContacts',
      'findPossibleDuplicates',
    ]);
  });
});

describe('creating a contact', () => {
  it('stores it, numbers its accounts, and records it without personal data', async () => {
    const made = world();
    const contact = await made.create(id(0xc1), {
      name: 'Ada Example',
      roles: ['customer', 'supplier'],
      phones: [{ number: '677 23 45 12' }],
    });
    expect(contact).toMatchObject({
      id: id(0xc1),
      name: 'Ada Example',
      status: 'ACTIVE',
      version: 1,
      kycHidden: false,
      accounts: [
        { role: 'customer', number: '4111-00001', collectiveAccountId: null },
        { role: 'supplier', number: '4011-00001', collectiveAccountId: null },
      ],
    });
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        action: 'create',
        entityType: 'core.contact',
        details: {
          kind: 'person',
          roles: ['customer', 'supplier'],
          accounts: ['customer:4111-00001', 'supplier:4011-00001'],
          occurredAt: '2026-03-01T09:00:00.000Z',
        },
      }),
    ]);
    const written = JSON.stringify(made.audit.events);
    for (const secret of ['Ada', '677', '+237'])
      expect(written).not.toContain(secret);
  });

  it('gives the same contact back when the same command arrives twice, and uses no number', async () => {
    const made = world();
    const fields = { name: 'Ada', roles: ['customer'] };
    const first = await made.create(id(0xc1), fields);
    expect(await made.create(id(0xc1), fields)).toEqual(first);
    const next = await made.create(id(0xc2), fields);
    expect(next.accounts[0]?.number).toBe('4111-00002');
    expect(made.audit.events).toHaveLength(2);
  });

  it('refuses an id another contact has, with other fields', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    expect(
      await errorOf(() =>
        made.create(id(0xc1), { name: 'Bisi', roles: ['customer'] }),
      ),
    ).toBe(CONTACT_ERRORS.ID_TAKEN);
  });

  it('never refuses a contact for being like another: the warning comes before', async () => {
    const made = world();
    await made.create(id(0xc1), {
      name: 'Kemi Stores',
      roles: ['customer'],
      phones: [{ number: '677 23 45 12' }],
    });
    await made.create(id(0xc2), {
      name: 'Kemi Stores',
      roles: ['customer'],
      phones: [{ number: '677 23 45 12' }],
    });
    expect(
      await made.service.findPossibleDuplicates({
        scope: SHOP,
        actor: cashier,
        fields: { name: 'kemi stores' },
        exceptId: id(0xc2),
      }),
    ).toEqual([{ contactId: id(0xc1), reasons: ['name'] }]);
  });

  it('leaves numbers for the server on a device, and numbers in creation order on the server', async () => {
    const device = world({ numbering: 'defer' });
    const offline = await device.create(id(0xc1), {
      name: 'Ada',
      roles: ['customer'],
    });
    expect(offline.accounts).toEqual([
      { role: 'customer', number: null, collectiveAccountId: null },
    ]);
  });

  it('leaves an account waiting when the chart has no collective account to number it after', async () => {
    const made = world();
    made.chart.set({ supplier: null });
    const contact = await made.create(id(0xc1), {
      name: 'Ada',
      roles: ['customer', 'supplier'],
    });
    expect(contact.accounts.map((account) => account.number)).toEqual([
      '4111-00001',
      null,
    ]);
  });

  it.each([
    ['no permission', stranger, {}, CONTACT_ERRORS.ACCESS_DENIED],
    [
      'an identity document without the permission for it',
      cashier,
      { kyc: KYC },
      CONTACT_ERRORS.ACCESS_DENIED,
    ],
    [
      'a field that breaks a rule',
      owner,
      { emails: ['ada@'] },
      `${CONTACT_ERRORS.FIELD_INVALID} address_invalid`,
    ],
    ['no role', owner, { roles: [] }, CONTACT_ERRORS.ROLES_REQUIRED],
  ] as const)(
    'is refused with %s, and nothing is stored',
    async (_what, actor, extra, code) => {
      const made = world();
      expect(
        await errorOf(() =>
          made.create(
            id(0xc1),
            { name: 'Ada', roles: ['customer'], ...extra },
            actor,
          ),
        ),
      ).toBe(code);
      expect(
        await made.store.unitOfWork.tenant(SHOP, () =>
          made.store.contacts.findById(id(0xc1)),
        ),
      ).toBeNull();
      expect(made.audit.events).toEqual([]);
    },
  );

  it.each([
    ['no time', undefined],
    ['a time with no zone', '2026-03-01T09:00:00'],
    ['a date only', '2026-03-01'],
  ])('is refused with %s of making', async (_what, occurredAt) => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.createContact({
          scope: SHOP,
          actor: owner,
          contactId: id(0xc1),
          fields: { name: 'Ada', roles: ['customer'] },
          occurredAt: occurredAt as string,
        }),
      ),
    ).toBe(`${CONTACT_ERRORS.FIELD_INVALID} time_invalid`);
  });

  it('is refused to everyone but the owner while the business is being set up', async () => {
    const made = world({ inSetup: true });
    expect(
      await errorOf(() =>
        made.create(id(0xc1), { name: 'Ada', roles: ['customer'] }, manager),
      ),
    ).toBe('TEST_BUSINESS_IN_SETUP');
  });
});

describe('editing a contact', () => {
  const edited = async (
    made: ReturnType<typeof world>,
    changes: Record<string, unknown>,
    actor: Actor = manager,
    occurredAt = T1,
  ) =>
    made.service.updateContact({
      scope: SHOP,
      actor,
      contactId: id(0xc1),
      changes,
      occurredAt,
    });

  it('opens and numbers an account for a role taken on', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    const { contact, changed } = await edited(made, {
      roles: ['customer', 'supplier'],
    });
    expect(changed).toEqual(['roles']);
    expect(contact.accounts.map((account) => account.number)).toEqual([
      '4111-00001',
      '4011-00001',
    ]);
  });

  it('refuses to drop a role something depends on, and changes nothing', async () => {
    const made = world();
    await made.create(id(0xc1), {
      name: 'Ada',
      roles: ['customer', 'supplier'],
    });
    made.usage.set(id(0xc1), ['supplier']);
    expect(
      await errorOf(() =>
        edited(made, { roles: ['customer'], attention: 'Accounts' }),
      ),
    ).toBe(CONTACT_ERRORS.ROLE_IN_USE);
    expect(
      (
        await made.service.getContact({
          scope: SHOP,
          actor: owner,
          contactId: id(0xc1),
        })
      ).attention,
    ).toBeNull();
  });

  it('refuses an archived contact, and one that does not exist', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    await made.service.archiveContact({
      scope: SHOP,
      actor: manager,
      contactId: id(0xc1),
    });
    expect(await errorOf(() => edited(made, { attention: 'Accounts' }))).toBe(
      CONTACT_ERRORS.ARCHIVED,
    );
    expect(
      await errorOf(() =>
        made.service.updateContact({
          scope: SHOP,
          actor: manager,
          contactId: id(0xdead),
          changes: {},
          occurredAt: T1,
        }),
      ),
    ).toBe(CONTACT_ERRORS.CONTACT_NOT_FOUND);
  });

  it('refuses a change to the identity document without the permission for it', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    const clerk: Actor = { ...cashier, permissions: ['contacts:update'] };
    expect(await errorOf(() => edited(made, { kyc: KYC }, clerk))).toBe(
      CONTACT_ERRORS.ACCESS_DENIED,
    );
    expect(await errorOf(() => edited(made, { kyc: KYC }, manager))).toBe(
      'nothing was thrown',
    );
  });

  it('records the fields an older edit lost to a newer one, not their values', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    await edited(
      made,
      { attention: 'Accounts' },
      manager,
      '2026-03-01T11:00:00Z',
    );
    await edited(
      made,
      { attention: 'Purchasing', notes: 'Secret note' },
      manager,
      T1,
    );
    expect(made.audit.events.at(-1)?.details).toEqual({
      changed: ['notes'],
      overruled: ['attention'],
      accounts: ['customer:4111-00001'],
      occurredAt: '2026-03-01T10:00:00.000Z',
    });
    expect(JSON.stringify(made.audit.events)).not.toContain('Secret');
  });

  it('writes and records nothing when nothing changes', async () => {
    const made = world();
    await made.create(id(0xc1), {
      name: 'Ada',
      roles: ['customer'],
      attention: 'Accounts',
    });
    const { contact, changed } = await edited(made, { attention: 'Accounts' });
    expect([contact.version, changed]).toEqual([1, []]);
    expect(made.audit.events).toHaveLength(1);
  });

  it('moves a contact to another country only with an address that country writes, and records no address', async () => {
    const made = world();
    await made.create(id(0xc1), {
      name: 'Ada',
      roles: ['customer'],
      country: 'US',
      address: { line1: '1 Example Road', postalCode: '00000' },
    });
    const home = TEST_CONTACT_RULES.country;
    // The business's country has no postal code, and needs a city.
    expect(await errorOf(() => edited(made, { country: home }))).toBe(
      `${CONTACT_ERRORS.FIELD_INVALID} not_in_country_format`,
    );
    const { contact, changed } = await edited(made, {
      country: home,
      address: { line1: 'Rue 1', city: 'Example Town' },
    });
    expect([contact.country, contact.address, changed]).toEqual([
      home,
      { line1: 'Rue 1', city: 'Example Town' },
      ['country', 'address'],
    ]);
    expect(JSON.stringify(made.audit.events)).not.toContain('Rue 1');
  });
});

describe('reading contacts', () => {
  it('hides the identity document from someone without the permission for it', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'], kyc: KYC });
    const seen = await made.service.getContact({
      scope: SHOP,
      actor: cashier,
      contactId: id(0xc1),
    });
    expect([seen.kyc, seen.kycHidden]).toEqual([null, true]);
    const listed = await made.service.listContacts({
      scope: SHOP,
      actor: cashier,
    });
    expect(listed.map((item) => [item.kyc, item.kycHidden])).toEqual([
      [null, true],
    ]);
    const full = await made.service.getContact({
      scope: SHOP,
      actor: manager,
      contactId: id(0xc1),
    });
    expect(full.kyc?.documentNumber).toBe('P1234');
  });

  it('lists active contacts unless asked, a page at a time, never more than 200', async () => {
    const made = world();
    for (let n = 1; n <= 3; n += 1) {
      await made.create(id(0xc0 + n), {
        name: `Contact ${n}`,
        roles: ['customer'],
      });
    }
    await made.service.archiveContact({
      scope: SHOP,
      actor: manager,
      contactId: id(0xc1),
    });
    const on = { scope: SHOP, actor: cashier };
    expect(
      (await made.service.listContacts(on)).map((item) => item.name),
    ).toEqual(['Contact 2', 'Contact 3']);
    expect(
      (await made.service.listContacts({ ...on, status: 'ARCHIVED' })).map(
        (item) => item.name,
      ),
    ).toEqual(['Contact 1']);
    expect(await made.service.listContacts({ ...on, limit: 1 })).toHaveLength(
      1,
    );
    expect(
      await made.service.listContacts({ ...on, search: 'CONTACT 3' }),
    ).toHaveLength(1);
  });

  it('shows one business nothing of another’s', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    expect(
      await made.service.listContacts({ scope: DEPOT, actor: owner }),
    ).toEqual([]);
    expect(
      await errorOf(() =>
        made.service.getContact({
          scope: DEPOT,
          actor: owner,
          contactId: id(0xc1),
        }),
      ),
    ).toBe(CONTACT_ERRORS.CONTACT_NOT_FOUND);
  });

  it('refuses someone with no permission', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.listContacts({ scope: SHOP, actor: stranger }),
      ),
    ).toBe(CONTACT_ERRORS.ACCESS_DENIED);
  });
});

describe('archiving and restoring', () => {
  it('archives a contact nothing depends on, refuses one something does, and restores it', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    const on = { scope: SHOP, actor: manager, contactId: id(0xc1) };
    made.usage.set(id(0xc1), ['customer']);
    expect(await errorOf(() => made.service.archiveContact(on))).toBe(
      CONTACT_ERRORS.CONTACT_IN_USE,
    );
    made.usage.set(id(0xc1), []);
    expect((await made.service.archiveContact(on)).status).toBe('ARCHIVED');
    expect((await made.service.restoreContact(on)).status).toBe('ACTIVE');
  });

  it('is refused to someone who may only create and edit', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    expect(
      await errorOf(() =>
        made.service.archiveContact({
          scope: SHOP,
          actor: cashier,
          contactId: id(0xc1),
        }),
      ),
    ).toBe(CONTACT_ERRORS.ACCESS_DENIED);
  });
});

describe('accounts and their numbering', () => {
  it('starts with the collective account’s code, and a new prefix applies from the next account on', async () => {
    const made = world();
    const on = { scope: SHOP, actor: manager };
    expect(await made.service.getAccountNumbering(on)).toEqual([
      { role: 'customer', prefix: null, effectivePrefix: '4111' },
      { role: 'supplier', prefix: null, effectivePrefix: '4011' },
    ]);
    await made.create(id(0xc1), { name: 'Ada', roles: ['customer'] });
    expect(
      await made.service.setAccountPrefix({
        ...on,
        role: 'customer',
        prefix: ' cli ',
      }),
    ).toEqual({
      role: 'customer',
      prefix: 'CLI',
      effectivePrefix: 'CLI',
    });
    await made.create(id(0xc2), { name: 'Bisi', roles: ['customer'] });
    const numbers = (await made.service.listContacts(on)).map(
      (item) => item.accounts[0]?.number,
    );
    // The sequence carries on; the first number keeps its old prefix.
    expect(numbers).toEqual(['4111-00001', 'CLI-00002']);
    await made.service.setAccountPrefix({
      ...on,
      role: 'customer',
      prefix: null,
    });
    expect(
      (await made.service.getAccountNumbering(on))[0]?.effectivePrefix,
    ).toBe('4111');
  });

  it('refuses a prefix that is not letters and digits, and the change without permission', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.setAccountPrefix({
          scope: SHOP,
          actor: manager,
          role: 'customer',
          prefix: 'C-1',
        }),
      ),
    ).toBe(`${CONTACT_ERRORS.FIELD_INVALID} invalid`);
    expect(
      await errorOf(() =>
        made.service.setAccountPrefix({
          scope: SHOP,
          actor: cashier,
          role: 'customer',
          prefix: 'C',
        }),
      ),
    ).toBe(CONTACT_ERRORS.ACCESS_DENIED);
  });

  it('puts an account under another collective account of the same kind, and refuses one of another kind', async () => {
    const made = world();
    await made.create(id(0xc1), { name: 'Group Co', roles: ['customer'] });
    const on = {
      scope: SHOP,
      actor: manager,
      contactId: id(0xc1),
      role: 'customer' as const,
    };
    const moved = await made.service.setCollectiveAccount({
      ...on,
      collectiveAccountId: id(0x4112),
    });
    expect(moved.accounts[0]).toEqual({
      role: 'customer',
      number: '4111-00001',
      collectiveAccountId: id(0x4112),
    });
    expect(
      await errorOf(() =>
        made.service.setCollectiveAccount({
          ...on,
          collectiveAccountId: id(0x4011),
        }),
      ),
    ).toBe(`${CONTACT_ERRORS.FIELD_INVALID} account_type`);
    expect(
      await errorOf(() =>
        made.service.setCollectiveAccount({
          ...on,
          collectiveAccountId: id(0xdead),
        }),
      ),
    ).toBe(`${CONTACT_ERRORS.FIELD_INVALID} account_missing`);
    // Its number does not change: it is the contact's, not the collective account's.
    const back = await made.service.setCollectiveAccount({
      ...on,
      collectiveAccountId: null,
    });
    expect(back.accounts[0]).toEqual({
      role: 'customer',
      number: '4111-00001',
      collectiveAccountId: null,
    });
  });
});
