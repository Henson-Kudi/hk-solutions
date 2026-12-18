import {
  COUNTRY_CODES,
  GENERIC_ADDRESS_FORMAT,
} from '@hk/country-packs/kernel';
import type { Result } from '@hk/platform/universal';
import {
  accountsAwaitingNumbers,
  numberAccount,
  planCollectiveAccount,
  type CollectiveCandidate,
} from './account-plans';
import {
  accountsFor,
  formatAuxiliaryNumber,
  parseAuxiliaryPrefix,
} from './auxiliary';
import {
  applyContactPatch,
  newContact,
  parseContactFields,
  type Contact,
} from './contact';
import { CONTACT_ERRORS } from './errors';

/**
 * Auxiliary accounts: each customer's and each supplier's own account,
 * kept beneath a collective account of the chart (ADR 0033).
 *
 * Every name and id here is invented.
 */

const RULES = {
  country: COUNTRY_CODES[0],
  documentTypes: [],
  addressFormat: () => GENERIC_ADDRESS_FORMAT,
};
const T0 = '2026-03-01T09:00:00.000Z';
const T1 = '2026-03-01T10:00:00.000Z';

const contact = (roles: string[]): Contact => {
  const fields = parseContactFields({ name: 'Ada Example', roles }, RULES);
  if (!fields.ok) throw fields.error;
  return newContact('contact-1', fields.value, T0);
};

const reasonOf = (result: Result<unknown>): unknown =>
  result.ok
    ? 'ok'
    : [result.error.code, (result.error.details ?? {})['reason']].join(' ');

describe('the accounts of a contact', () => {
  it('has one for each customer or supplier role, waiting for its number', () => {
    expect(contact(['customer', 'supplier']).accounts).toEqual([
      { role: 'customer', number: null, collectiveAccountId: null },
      { role: 'supplier', number: null, collectiveAccountId: null },
    ]);
    expect(contact(['supplier']).accounts).toEqual([
      { role: 'supplier', number: null, collectiveAccountId: null },
    ]);
  });

  it('has none for an employee: staff accounts come with HR', () => {
    expect(contact(['employee']).accounts).toEqual([]);
  });

  it('gains an account when a role is taken on, and keeps one, with its number, when a role is given up', () => {
    const customer = numberAccount(
      contact(['customer']),
      'customer',
      '4111-00001',
    );
    const both = applyContactPatch(
      customer,
      { roles: ['customer', 'supplier'] },
      T1,
    ).contact;
    expect(both.accounts).toEqual([
      { role: 'customer', number: '4111-00001', collectiveAccountId: null },
      { role: 'supplier', number: null, collectiveAccountId: null },
    ]);
    const supplierOnly = applyContactPatch(
      both,
      { roles: ['supplier'] },
      T1,
    ).contact;
    // The customer account stays, so taking the role back finds it again.
    expect(supplierOnly.accounts.map((account) => account.number)).toEqual([
      '4111-00001',
      null,
    ]);
    expect(accountsFor(['customer'], supplierOnly.accounts)).toEqual(
      supplierOnly.accounts,
    );
  });

  it('lists the accounts still waiting for a number, customers first', () => {
    const both = contact(['supplier', 'customer']);
    expect(accountsAwaitingNumbers(both)).toEqual(['customer', 'supplier']);
    expect(
      accountsAwaitingNumbers(numberAccount(both, 'customer', 'C-00001')),
    ).toEqual(['supplier']);
  });

  it('never renumbers an account that has a number', () => {
    const numbered = numberAccount(
      contact(['customer']),
      'customer',
      '4111-00001',
    );
    expect(numberAccount(numbered, 'customer', 'C-00099')).toEqual(numbered);
  });
});

describe('an auxiliary number', () => {
  it('is the prefix, a dash, and the sequence on at least five digits', () => {
    expect(formatAuxiliaryNumber('4111', 42)).toBe('4111-00042');
    expect(formatAuxiliaryNumber('C', 123456)).toBe('C-123456');
  });

  it('never comes out the same from two prefixes', () => {
    expect(formatAuxiliaryNumber('C', 100001)).not.toBe(
      formatAuxiliaryNumber('C1', 1),
    );
  });

  it('takes a prefix of letters and digits, in capitals', () => {
    expect(parseAuxiliaryPrefix(' cli ')).toEqual({ ok: true, value: 'CLI' });
    expect(parseAuxiliaryPrefix('4111')).toEqual({ ok: true, value: '4111' });
  });

  it.each([
    ['nothing', ''],
    ['a dash', 'C-1'],
    ['a space inside', 'C 1'],
    ['13 characters', 'A'.repeat(13)],
    ['something that is not text', 4111],
  ])('refuses a prefix of %s', (_what, prefix) => {
    expect(reasonOf(parseAuxiliaryPrefix(prefix))).toBe(
      `${CONTACT_ERRORS.FIELD_INVALID} invalid`,
    );
  });
});

describe('the collective account of an auxiliary account', () => {
  const fine: CollectiveCandidate = {
    exists: true,
    postable: true,
    sameTypeAsRole: true,
    branchOwned: false,
  };

  it('can be another account of the same kind, and back to the role’s own', () => {
    const moved = planCollectiveAccount(
      contact(['customer']),
      'customer',
      'account-4112',
      fine,
    );
    expect(moved.ok && moved.value.accounts[0]?.collectiveAccountId).toBe(
      'account-4112',
    );
    if (!moved.ok) return;
    const back = planCollectiveAccount(moved.value, 'customer', null, null);
    expect(back.ok && back.value.accounts[0]?.collectiveAccountId).toBeNull();
  });

  it.each([
    ['a role the contact does not have', 'supplier', fine, 'role_missing'],
    [
      'an account that is not in the chart',
      'customer',
      { ...fine, exists: false },
      'account_missing',
    ],
    [
      'an account with sub-accounts or archived',
      'customer',
      { ...fine, postable: false },
      'account_not_postable',
    ],
    [
      'an account of another type',
      'customer',
      { ...fine, sameTypeAsRole: false },
      'account_type',
    ],
    [
      'a branch’s own account',
      'customer',
      { ...fine, branchOwned: true },
      'account_branch_owned',
    ],
  ] as const)('is refused for %s', (_what, role, candidate, reason) => {
    expect(
      reasonOf(
        planCollectiveAccount(
          contact(['customer']),
          role,
          'account-x',
          candidate,
        ),
      ),
    ).toBe(`${CONTACT_ERRORS.FIELD_INVALID} ${reason}`);
  });
});
