import {
  BUSINESS_PREFIX,
  COUNTRIES_PREFIX,
  CORE_BUSINESS_ROUTES,
  changeLegalDetailsRequest,
  homeFocusRequest,
  myAccess,
  updateBusinessRequest,
} from './business';
import { CORE_PUBLIC_ROUTES } from './gateway';

describe('the routes of a business (ADR 0099)', () => {
  it('are under /business, which needs a business; /countries does not', () => {
    for (const route of Object.values(CORE_BUSINESS_ROUTES)) {
      expect(`${route}/`.startsWith(`${BUSINESS_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toEqual(
      expect.arrayContaining([
        { prefix: BUSINESS_PREFIX, kind: 'business' },
        { prefix: COUNTRIES_PREFIX, kind: 'account' },
      ]),
    );
  });
});

describe('a change to the everyday details', () => {
  it('takes any one of them', () => {
    expect(updateBusinessRequest.parse({ name: 'Ada' })).toEqual({
      name: 'Ada',
    });
  });

  // Each of these needs a step-up, or never changes.
  it.each([
    'legalName',
    'legalForm',
    'registration',
    'country',
    'currency',
    'status',
  ])('refuses %s', (field) => {
    expect(
      updateBusinessRequest.safeParse({ name: 'Ada', [field]: 'x' }).success,
    ).toBe(false);
  });

  it('refuses one that changes nothing', () => {
    expect(updateBusinessRequest.safeParse({}).success).toBe(false);
  });
});

describe('a change to the legal details', () => {
  it('takes any of them, and null to take the legal name away', () => {
    for (const body of [
      { legalName: null },
      { legalForm: 'sarl' },
      { registration: { niu: 'x' } },
    ]) {
      expect(changeLegalDetailsRequest.parse(body)).toEqual(body);
    }
  });

  it.each([
    ['nothing', {}],
    ['the trade name', { legalForm: 'sarl', name: 'Ada' }],
    ['a number that is not text', { registration: { niu: 1 } }],
  ])('refuses %s', (_what, body) => {
    expect(changeLegalDetailsRequest.safeParse(body).success).toBe(false);
  });
});

describe('what a person may do in a business (ADR 0135)', () => {
  it('names every branch with null, and a few by id', () => {
    const base = {
      businessId: '01940000-0000-7000-8000-000000000001',
      isOwner: false,
      roleKey: 'cashier',
      permissions: ['sales:sell'],
      homeFocus: null,
    };
    expect(myAccess.parse({ ...base, branchIds: null }).branchIds).toBeNull();
    expect(
      myAccess.parse({
        ...base,
        branchIds: ['01940000-0000-7000-8000-000000000002'],
      }).branchIds,
    ).toHaveLength(1);
    expect(myAccess.safeParse({ ...base }).success).toBe(false);
  });

  it('says what Home is arranged around, one of four or nothing yet (ADR 0140)', () => {
    const base = {
      businessId: '01940000-0000-7000-8000-000000000001',
      isOwner: true,
      roleKey: 'owner',
      permissions: [],
      branchIds: null,
    };
    expect(myAccess.parse({ ...base, homeFocus: null }).homeFocus).toBeNull();
    expect(myAccess.parse({ ...base, homeFocus: 'accountant' }).homeFocus).toBe(
      'accountant',
    );
    expect(myAccess.safeParse({ ...base, homeFocus: 'boss' }).success).toBe(
      false,
    );
    expect(homeFocusRequest.safeParse({ focus: 'manager' }).success).toBe(true);
    expect(homeFocusRequest.safeParse({ focus: 'boss' }).success).toBe(false);
    expect(
      homeFocusRequest.safeParse({ focus: 'owner', extra: 1 }).success,
    ).toBe(false);
  });
});
