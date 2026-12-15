import {
  CONTACTS_PREFIX,
  CORE_CONTACT_ROUTES,
  contactOpeningBalanceRequest,
  createContactRequest,
  findDuplicatesRequest,
  listContactsQuery,
  setAccountPrefixRequest,
  updateContactRequest,
} from './contacts';
import { CORE_PUBLIC_ROUTES } from './gateway';

const ID = '018f2c1e-7a3b-7c4d-8e5f-60718293a4b5';

describe('the contacts routes', () => {
  it('all sit under /contacts, a prefix the gateway forwards for a business', () => {
    for (const route of Object.values(CORE_CONTACT_ROUTES)) {
      expect(route.startsWith(CONTACTS_PREFIX)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: CONTACTS_PREFIX,
      kind: 'business',
    });
  });
});

describe('a new contact', () => {
  it('needs an id, a kind, a name and a role; the rest may be left out', () => {
    expect(
      createContactRequest.safeParse({
        contactId: ID,
        fields: { kind: 'person', name: 'Bea Example', roles: ['customer'] },
      }).success,
    ).toBe(true);
    expect(
      createContactRequest.safeParse({
        contactId: ID,
        fields: { kind: 'person', name: 'Bea Example', roles: [] },
      }).success,
    ).toBe(false);
    expect(
      createContactRequest.safeParse({
        contactId: 'not-an-id',
        fields: { kind: 'person', name: 'Bea Example', roles: ['customer'] },
      }).success,
    ).toBe(false);
  });

  it('refuses a field it does not know', () => {
    expect(
      createContactRequest.safeParse({
        contactId: ID,
        fields: {
          kind: 'person',
          name: 'Bea Example',
          roles: ['customer'],
          balance: '100',
        },
      }).success,
    ).toBe(false);
  });

  it('takes the time it was made as an ISO time, or none', () => {
    const fields = { kind: 'person', name: 'Bea Example', roles: ['customer'] };
    expect(
      createContactRequest.safeParse({
        contactId: ID,
        fields,
        occurredAt: '2026-03-20T09:15:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      createContactRequest.safeParse({
        contactId: ID,
        fields,
        occurredAt: 'yesterday',
      }).success,
    ).toBe(false);
  });
});

describe('an edit', () => {
  it('changes at least one field', () => {
    expect(updateContactRequest.safeParse({ changes: {} }).success).toBe(false);
    expect(
      updateContactRequest.safeParse({ changes: { city: null } }).success,
    ).toBe(true);
  });
});

describe('the list', () => {
  it('gives 50 unless asked, and never more than 100', () => {
    expect(listContactsQuery.parse({}).limit).toBe(50);
    expect(listContactsQuery.parse({ limit: '100' }).limit).toBe(100);
    expect(listContactsQuery.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('takes as its mark only what a mark can hold', () => {
    expect(listContactsQuery.safeParse({ after: 'abc_-09' }).success).toBe(
      true,
    );
    expect(listContactsQuery.safeParse({ after: 'a b' }).success).toBe(false);
  });
});

describe('the other requests', () => {
  it('looks for duplicates among the fields that may match', () => {
    expect(
      findDuplicatesRequest.safeParse({ fields: { name: 'Bea' } }).success,
    ).toBe(true);
    expect(
      findDuplicatesRequest.safeParse({ fields: { city: 'Douala' } }).success,
    ).toBe(false);
  });

  it('takes an opening balance above zero, as a decimal string', () => {
    const balance = {
      role: 'customer',
      amount: '75000.50',
      side: 'owed_to_us',
      offsetAccountId: ID,
      branchId: ID,
    };
    expect(contactOpeningBalanceRequest.safeParse(balance).success).toBe(true);
    for (const amount of ['-5', '1e3', 75000]) {
      expect(
        contactOpeningBalanceRequest.safeParse({ ...balance, amount }).success,
      ).toBe(false);
    }
    expect(
      contactOpeningBalanceRequest.safeParse({ ...balance, role: 'employee' })
        .success,
    ).toBe(false);
  });

  it('clears a prefix with null', () => {
    expect(setAccountPrefixRequest.safeParse({ prefix: null }).success).toBe(
      true,
    );
    expect(
      setAccountPrefixRequest.safeParse({ prefix: 'ABCDEFGHIJKLM' }).success,
    ).toBe(false);
  });
});
