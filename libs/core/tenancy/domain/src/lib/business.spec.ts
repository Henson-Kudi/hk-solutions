import {
  BUSINESS_SETUP_STEPS,
  TENANCY_RULES,
  isBusinessSetupStep,
  isSetupComplete,
  lockedIdentityChanges,
  mayEnterBusiness,
  missingRegistration,
  parseBusinessIdentity,
  parseRegistration,
  parseTenancyName,
  registrationNumbers,
  sharedRegistrationNumbers,
  withSetupStepDone,
  type Business,
  type BusinessIdentityInput,
  type RegisteredBusiness,
} from './business';
import { TENANCY_ERRORS } from './errors';
import { createTestBusinessPack } from './test-pack';

// Every name and number in this file is invented.

const pack = createTestBusinessPack();
const fields = pack.business.registrationFields;

const VALID: BusinessIdentityInput = {
  name: 'Ada Shop',
  legalForm: 'ltd',
  registration: { tax_id: '123456', regime: 'small' },
};

const failureOf = (result: {
  ok: boolean;
  error?: { code: string; details: unknown; message: string };
}) => (result.ok ? null : result.error);

describe('tenancy rules', () => {
  it('are the ones the ADR records', () => {
    expect(TENANCY_RULES).toEqual({
      nameMinLength: 2,
      nameMaxLength: 80,
      legalNameMaxLength: 120,
      maxBusinessesPerTenant: 20,
      maxTenantsPerOwner: 5,
      registrationValueMaxLength: 100,
    });
    expect(BUSINESS_SETUP_STEPS).toEqual(['chart', 'products']);
  });
});

describe('parseTenancyName', () => {
  it('puts a name on one line with single spaces', () => {
    expect(parseTenancyName('  Ada\n Shop \t & Sons ')).toEqual({
      ok: true,
      value: 'Ada Shop & Sons',
    });
  });

  it('accepts 2 to 80 characters, counting characters and not bytes', () => {
    expect(parseTenancyName('Aé').ok).toBe(true);
    expect(parseTenancyName('é'.repeat(80)).ok).toBe(true);
    for (const name of ['', ' ', 'A', 'é'.repeat(81), 7, null, undefined]) {
      expect(failureOf(parseTenancyName(name))?.code).toBe(
        TENANCY_ERRORS.NAME_INVALID,
      );
    }
  });
});

/** The test pack, with its tax number asked for before the first invoice. */
const later = fields.map((field) =>
  field.key === 'tax_id'
    ? { ...field, requiredFrom: 'first_invoice' as const }
    : field,
);

describe('a field required before the first invoice (ADR 0139)', () => {
  it('may be left out to start', () => {
    expect(parseRegistration({ regime: 'small' }, later)).toEqual({
      ok: true,
      value: { regime: 'small' },
    });
  });

  it('is still checked when given', () => {
    expect(
      failureOf(parseRegistration({ tax_id: '12345', regime: 'small' }, later))
        ?.details,
    ).toEqual({ field: 'tax_id', reason: 'invalid' });
  });

  it('is listed as missing until it is there, with any other required field', () => {
    expect(missingRegistration({ regime: 'small' }, later)).toEqual(['tax_id']);
    expect(missingRegistration({}, later)).toEqual(['tax_id', 'regime']);
    expect(
      missingRegistration({ tax_id: '123456', regime: 'small' }, later),
    ).toEqual([]);
  });
});

describe('sharedRegistrationNumbers', () => {
  const others: RegisteredBusiness[] = [
    {
      businessId: 'b-1',
      name: 'Ada Shop',
      registration: { tax_id: '123456', reg_no: 'RC 12', regime: 'small' },
    },
    {
      businessId: 'b-2',
      name: 'Ada Workshop',
      registration: { tax_id: '654321', regime: 'small' },
    },
  ];

  it('finds the ID numbers another of the person’s businesses already has', () => {
    expect(
      sharedRegistrationNumbers(
        { tax_id: '123456', reg_no: 'RC 99' },
        others,
        fields,
      ),
    ).toEqual([
      { field: 'tax_id', businessId: 'b-1', businessName: 'Ada Shop' },
    ]);
  });

  it('compares ID numbers only, never a choice such as the regime', () => {
    expect(
      sharedRegistrationNumbers({ regime: 'small' }, others, fields),
    ).toEqual([]);
  });

  it('finds nothing when nothing is shared', () => {
    expect(
      sharedRegistrationNumbers({ tax_id: '111111' }, others, fields),
    ).toEqual([]);
  });
});

describe('registrationNumbers (ADR 0141)', () => {
  it('gives the ID numbers, never a number the pack does not mark, nor a choice', () => {
    expect(
      registrationNumbers(
        { tax_id: '123456', reg_no: 'RC 12', regime: 'small' },
        fields,
      ),
    ).toEqual([{ field: 'tax_id', value: '123456' }]);
  });

  it('leaves out an ID number not given yet', () => {
    expect(registrationNumbers({ regime: 'small' }, fields)).toEqual([]);
    expect(registrationNumbers({ tax_id: '' }, fields)).toEqual([]);
  });
});

describe('parseRegistration', () => {
  it('returns each value in the pack’s canonical form', () => {
    expect(
      parseRegistration(
        { tax_id: ' 123-456 ', reg_no: ' RC 12 ', regime: 'standard' },
        fields,
      ),
    ).toEqual({
      ok: true,
      value: { tax_id: '123456', reg_no: 'RC 12', regime: 'standard' },
    });
  });

  it('leaves out an optional field that was not given', () => {
    for (const reg_no of [undefined, null, '', '   ']) {
      expect(
        parseRegistration(
          { tax_id: '123456', regime: 'small', reg_no },
          fields,
        ),
      ).toEqual({ ok: true, value: { tax_id: '123456', regime: 'small' } });
    }
  });

  it.each([
    ['a required field missing', { regime: 'small' }, 'tax_id', 'required'],
    [
      'a required field empty',
      { tax_id: '  ', regime: 'small' },
      'tax_id',
      'required',
    ],
    [
      'a value the pack refuses',
      { tax_id: '12345', regime: 'small' },
      'tax_id',
      'invalid',
    ],
    [
      'a choice that is not offered',
      { tax_id: '123456', regime: 'huge' },
      'regime',
      'not_an_option',
    ],
    [
      'a value that is not text',
      { tax_id: 123456, regime: 'small' },
      'tax_id',
      'invalid',
    ],
    [
      'a value that is far too long',
      { tax_id: '123456', regime: 'small', reg_no: 'x'.repeat(101) },
      'reg_no',
      'invalid',
    ],
    [
      'a field the country does not ask for',
      { tax_id: '123456', regime: 'small', secret_note: 'x' },
      '?',
      'unknown_field',
    ],
  ])('refuses %s', (_what, input, field, reason) => {
    const failure = failureOf(parseRegistration(input, fields));
    expect(failure?.code).toBe(TENANCY_ERRORS.REGISTRATION_INVALID);
    expect(failure?.details).toEqual({ field, reason });
  });

  it('never repeats a value, or an unknown key, in the error', () => {
    const failures = [
      failureOf(
        parseRegistration({ tax_id: '99887', regime: 'small' }, fields),
      ),
      failureOf(
        parseRegistration({ tax_id: '123456', regime: 'colossal' }, fields),
      ),
      failureOf(
        parseRegistration(
          { tax_id: '123456', regime: 'small', smuggled_key: 'x' },
          fields,
        ),
      ),
    ];
    const written = JSON.stringify(
      failures.map((failure) => [failure?.message, failure?.details]),
    );
    expect(written).not.toMatch(/99887|colossal|smuggled_key/);
  });

  it('treats anything that is not an object as nothing given', () => {
    for (const input of [undefined, null, 'text', 7, ['tax_id']]) {
      expect(failureOf(parseRegistration(input, fields))?.details).toEqual({
        field: 'tax_id',
        reason: 'required',
      });
    }
  });

  it('asks for nothing when the country asks for nothing', () => {
    expect(parseRegistration(undefined, [])).toEqual({ ok: true, value: {} });
  });
});

describe('parseBusinessIdentity', () => {
  it('fills in the country’s defaults', () => {
    expect(parseBusinessIdentity(VALID, pack)).toEqual({
      ok: true,
      value: {
        name: 'Ada Shop',
        legalName: null,
        legalForm: 'ltd',
        currency: 'XTS',
        // The first of the country's time zones.
        timeZone: 'Africa/Douala',
        fiscalYearStartMonth: 7,
        accountingBasis: 'accrual',
        registration: { tax_id: '123456', regime: 'small' },
      },
    });
  });

  it('keeps what was chosen', () => {
    expect(
      parseBusinessIdentity(
        {
          ...VALID,
          legalName: ' Ada  Trading Limited ',
          legalForm: 'sole',
          currency: 'XXX',
          timeZone: 'Asia/Dubai',
          fiscalYearStartMonth: 1,
          accountingBasis: 'cash',
        },
        pack,
      ),
    ).toMatchObject({
      ok: true,
      value: {
        legalName: 'Ada Trading Limited',
        legalForm: 'sole',
        currency: 'XXX',
        timeZone: 'Asia/Dubai',
        fiscalYearStartMonth: 1,
        accountingBasis: 'cash',
      },
    });
  });

  it.each([
    ['no name', { name: '' }, TENANCY_ERRORS.NAME_INVALID],
    [
      'a legal name that is too long',
      { legalName: 'x'.repeat(121) },
      TENANCY_ERRORS.NAME_INVALID,
    ],
    [
      'a legal form of another country',
      { legalForm: 'gmbh' },
      TENANCY_ERRORS.LEGAL_FORM_INVALID,
    ],
    [
      'no legal form',
      { legalForm: undefined },
      TENANCY_ERRORS.LEGAL_FORM_INVALID,
    ],
    [
      'a currency the country does not allow',
      { currency: 'USD' },
      TENANCY_ERRORS.CURRENCY_INVALID,
    ],
    [
      'a time zone of another country',
      { timeZone: 'Europe/Paris' },
      TENANCY_ERRORS.TIME_ZONE_INVALID,
    ],
    [
      'a time zone that is not text',
      { timeZone: 1 },
      TENANCY_ERRORS.TIME_ZONE_INVALID,
    ],
    [
      'month 0',
      { fiscalYearStartMonth: 0 },
      TENANCY_ERRORS.FISCAL_YEAR_INVALID,
    ],
    [
      'month 13',
      { fiscalYearStartMonth: 13 },
      TENANCY_ERRORS.FISCAL_YEAR_INVALID,
    ],
    [
      'half a month',
      { fiscalYearStartMonth: 6.5 },
      TENANCY_ERRORS.FISCAL_YEAR_INVALID,
    ],
    [
      'a month as text',
      { fiscalYearStartMonth: '7' },
      TENANCY_ERRORS.FISCAL_YEAR_INVALID,
    ],
    [
      'an unknown accounting basis',
      { accountingBasis: 'hybrid' },
      TENANCY_ERRORS.ACCOUNTING_BASIS_INVALID,
    ],
    [
      'a registration the country refuses',
      { registration: { tax_id: '1', regime: 'small' } },
      TENANCY_ERRORS.REGISTRATION_INVALID,
    ],
  ])('refuses %s', (_what, change, code) => {
    expect(
      failureOf(parseBusinessIdentity({ ...VALID, ...change }, pack))?.code,
    ).toBe(code);
  });
});

describe('set-up', () => {
  const setup = { status: 'SETUP', setupStepsDone: [] } as const;

  it('knows its steps', () => {
    expect(isBusinessSetupStep('chart')).toBe(true);
    expect(isBusinessSetupStep('products')).toBe(true);
    for (const step of ['', 'billing', 'CHART', 7, null]) {
      expect(isBusinessSetupStep(step)).toBe(false);
    }
    expect(isSetupComplete([])).toBe(false);
    expect(isSetupComplete(['chart'])).toBe(false);
    expect(isSetupComplete(['products', 'chart'])).toBe(true);
  });

  it('stays in set-up until every step is finished, whatever the order', () => {
    const afterProducts = withSetupStepDone(setup, 'products');
    expect(afterProducts).toEqual({
      status: 'SETUP',
      setupStepsDone: ['products'],
    });
    // Steps are kept in their fixed order, not the order they were done in.
    expect(withSetupStepDone(afterProducts, 'chart')).toEqual({
      status: 'ACTIVE',
      setupStepsDone: ['chart', 'products'],
    });
  });

  it('changes nothing when a step is finished twice', () => {
    const once = withSetupStepDone(setup, 'chart');
    expect(withSetupStepDone(once, 'chart')).toEqual(once);
  });

  it('never sends an open business back into set-up', () => {
    expect(
      withSetupStepDone({ status: 'ACTIVE', setupStepsDone: [] }, 'chart'),
    ).toEqual({ status: 'ACTIVE', setupStepsDone: ['chart'] });
  });
});

describe('mayEnterBusiness', () => {
  it('lets only the owner into a business that is being set up', () => {
    expect(mayEnterBusiness({ status: 'SETUP' }, { isOwner: true })).toBe(true);
    expect(mayEnterBusiness({ status: 'SETUP' }, { isOwner: false })).toBe(
      false,
    );
  });

  it('lets every member into an open business', () => {
    expect(mayEnterBusiness({ status: 'ACTIVE' }, { isOwner: false })).toBe(
      true,
    );
    expect(mayEnterBusiness({ status: 'ACTIVE' }, { isOwner: true })).toBe(
      true,
    );
  });
});

describe('lockedIdentityChanges', () => {
  const identity = {
    name: 'Ada Shop',
    legalName: null,
    legalForm: 'ltd',
    currency: 'XTS',
    timeZone: 'Africa/Douala',
    fiscalYearStartMonth: 7,
    accountingBasis: 'accrual',
    registration: { tax_id: '123456', regime: 'small' },
  } as const;
  const business = (status: Business['status']): Business => ({
    ...identity,
    id: 'business-1',
    tenantId: 'tenant-1',
    country: pack.code,
    status,
    setupStepsDone: [],
    createdAt: '2026-11-28T09:00:00.000Z',
    version: 1,
  });
  const changed = {
    ...identity,
    name: 'Ada Stores',
    legalForm: 'sole',
    currency: 'XXX',
    timeZone: 'Asia/Dubai',
    fiscalYearStartMonth: 1,
    accountingBasis: 'cash',
    registration: { tax_id: '654321', regime: 'standard' },
  } as const;

  it('never lets the currency change', () => {
    expect(lockedIdentityChanges(business('SETUP'), changed)).toEqual([
      'currency',
    ]);
  });

  it('fixes the time zone, the fiscal year and the basis once set-up is finished', () => {
    expect(lockedIdentityChanges(business('ACTIVE'), changed)).toEqual([
      'currency',
      'timeZone',
      'fiscalYearStartMonth',
      'accountingBasis',
    ]);
  });

  it('lets the name, the legal form and the registration change at any time', () => {
    for (const status of ['SETUP', 'ACTIVE'] as const) {
      expect(
        lockedIdentityChanges(business(status), {
          ...identity,
          name: 'Ada Stores',
          legalName: 'Ada Stores Limited',
          legalForm: 'sole',
          registration: { tax_id: '654321', regime: 'standard' },
        }),
      ).toEqual([]);
    }
  });
});
