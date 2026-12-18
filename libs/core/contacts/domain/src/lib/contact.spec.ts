import {
  ADDRESS_ERRORS,
  COUNTRY_CODES,
  GENERIC_ADDRESS_FORMAT,
  type AddressFormat,
} from '@hk/country-packs/kernel';
import {
  isDomainError,
  localizedText,
  type Result,
} from '@hk/platform/universal';
import {
  CONTACT_FIELDS,
  applyContactPatch,
  checkAddressInCountry,
  findPossibleDuplicates,
  nameKeyOf,
  newContact,
  parseContactFields,
  parseContactPatch,
  type Contact,
  type ContactFields,
  type ContactRules,
} from './contact';
import { CONTACT_ERRORS } from './errors';
import { judgeRoleChange, planArchive, planRestore } from './lifecycle';
import { parseContactPhone } from './phone';

/**
 * The rules of a contact. Cases follow BizTrack's contact rules where we
 * keep them, and our own where we decided otherwise (ADR 0033): names are
 * not unique, a duplicate is a warning, and a contact has several roles.
 *
 * Every name, number and id here is invented. The phone numbers are in
 * ranges the numbering plans keep for fiction or tests where there is one.
 */

/** The first country with a pack: phone numbers typed without a code are its own. */
const HOME = COUNTRY_CODES[0];

/** A country without a pack: one whose fictional phone range is known. */
const ABROAD = 'US';

/**
 * A made-up way the home country writes an address: a street line, a
 * district, a required city and a region from a list.
 */
const HOME_FORMAT: AddressFormat = {
  lines: [
    [{ part: 'line1', label: localizedText('Street', 'Rue'), required: false }],
    [
      {
        part: 'area',
        label: localizedText('District', 'Quartier'),
        required: false,
      },
    ],
    [{ part: 'city', label: localizedText('City', 'Ville'), required: true }],
    [
      {
        part: 'region',
        label: localizedText('Region', 'Région'),
        required: false,
        options: [
          { key: 'north', label: localizedText('North', 'Nord') },
          { key: 'south', label: localizedText('South', 'Sud') },
        ],
      },
    ],
  ],
};

const FORMATS = new Map<string, AddressFormat>([[HOME, HOME_FORMAT]]);

const RULES: ContactRules = {
  country: HOME,
  documentTypes: ['national_id', 'passport'],
  addressFormat: (country) => FORMATS.get(country) ?? GENERIC_ADDRESS_FORMAT,
};

const T0 = '2026-03-01T09:00:00.000Z';
const T1 = '2026-03-01T10:00:00.000Z';
const T2 = '2026-03-01T11:00:00.000Z';

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const failureOf = (
  result: Result<unknown>,
): { code: string; field?: unknown; reason?: unknown } => {
  if (result.ok) return { code: 'ok' };
  const details = isDomainError(result.error)
    ? result.error.details
    : undefined;
  return {
    code: result.error.code,
    field: details?.['field'],
    reason: details?.['reason'],
  };
};

const fields = (input: Record<string, unknown> = {}): ContactFields =>
  valueOf(
    parseContactFields(
      { name: 'Ada Example', roles: ['customer'], ...input },
      RULES,
    ),
  );

const contact = (
  input: Record<string, unknown> = {},
  id = 'contact-1',
): Contact => newContact(id, fields(input), T0);

/** An edit made at `at`, read against the contact it is for. */
const patchOf = (input: unknown, on: Contact = contact(), at: string = T1) =>
  parseContactPatch(input, RULES, on, at);

describe('the fields of a new contact', () => {
  it('needs only a name and a role, and fills the rest with nothing', () => {
    expect(fields()).toEqual({
      kind: 'person',
      name: 'Ada Example',
      roles: ['customer'],
      country: HOME,
      phones: [],
      emails: [],
      address: null,
      attention: null,
      taxIds: [],
      notes: null,
      kyc: null,
    });
  });

  it.each([
    ['no name', { name: undefined }, 'name', 'required'],
    ['a blank name', { name: '   ' }, 'name', 'required'],
    ['a name of symbols only', { name: '--- !!' }, 'name', 'required'],
    ['a name of 201 characters', { name: 'a'.repeat(201) }, 'name', 'too_long'],
    ['a name that is not text', { name: 42 }, 'name', 'not_text'],
    ['a kind that does not exist', { kind: 'robot' }, 'kind', 'unknown'],
    ['a role that does not exist', { roles: ['investor'] }, 'roles', 'unknown'],
    ['roles that are not a list', { roles: 'customer' }, 'roles', 'not_a_list'],
    [
      'an attention line of 201 characters',
      { attention: 'a'.repeat(201) },
      'attention',
      'too_long',
    ],
    ['a country that does not exist', { country: 'XX' }, 'country', 'unknown'],
    ['a country in lower case', { country: 'us' }, 'country', 'unknown'],
    ['no country', { country: null }, 'country', 'unknown'],
    [
      'notes of 2,001 characters',
      { notes: 'a'.repeat(2001) },
      'notes',
      'too_long',
    ],
  ])('refuses %s', (_what, input, field, reason) => {
    expect(
      failureOf(
        parseContactFields(
          { name: 'Ada Example', roles: ['customer'], ...input },
          RULES,
        ),
      ),
    ).toEqual({ code: CONTACT_ERRORS.FIELD_INVALID, field, reason });
  });

  it('refuses a contact with no role', () => {
    expect(
      failureOf(parseContactFields({ name: 'Ada', roles: [] }, RULES)).code,
    ).toBe(CONTACT_ERRORS.ROLES_REQUIRED);
  });

  it('tidies text: spaces trimmed and made single, empty text taken as nothing', () => {
    expect(
      fields({
        name: '  Kemi   Stores ',
        attention: '  Accounts   desk ',
        notes: '  Pays on Fridays.\n  Ask for Bisi.  ',
      }),
    ).toMatchObject({
      name: 'Kemi Stores',
      attention: 'Accounts desk',
      // Notes keep their lines.
      notes: 'Pays on Fridays.\n  Ask for Bisi.',
    });
  });

  it('keeps roles once each, in a fixed order, whatever order they come in', () => {
    expect(
      fields({ roles: ['supplier', 'customer', 'supplier'] }).roles,
    ).toEqual(['customer', 'supplier']);
  });

  it('takes an organisation as well as a person', () => {
    expect(fields({ kind: 'organisation' }).kind).toBe('organisation');
  });
});

describe('phone numbers', () => {
  it('reads a number typed with its country code, whatever its spacing', () => {
    expect(valueOf(parseContactPhone('+237 677 23-45 12', HOME))).toBe(
      '+237677234512',
    );
  });

  it('reads a number typed the local way as one of the business’s country', () => {
    expect(valueOf(parseContactPhone('677 23 45 12', HOME))).toBe(
      '+237677234512',
    );
    expect(valueOf(parseContactPhone('050 123 4567', COUNTRY_CODES[1]))).toBe(
      '+971501234567',
    );
  });

  it.each([
    ['too few digits', '12345'],
    ['letters', '677 ABC 512'],
    ['a code that is not a country’s', '+999 123 456 789'],
    ['nothing', ''],
    ['something that is not text', 677234512],
  ])('refuses %s', (_what, input) => {
    expect(failureOf(parseContactPhone(input, HOME))).toMatchObject({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'phones',
      reason: 'number_invalid',
    });
  });

  it('keeps each number once, with a label and whether WhatsApp may reach it', () => {
    expect(
      fields({
        phones: [
          { number: '677 23 45 12', label: ' Shop ', whatsapp: true },
          { number: '+237 699 00 00 01' },
        ],
      }).phones,
    ).toEqual([
      { number: '+237677234512', label: 'Shop', whatsapp: true },
      { number: '+237699000001', label: null, whatsapp: false },
    ]);
  });

  it.each([
    [
      'the same number twice, typed two ways',
      [{ number: '677 23 45 12' }, { number: '+237677234512' }],
      'repeated',
    ],
    [
      'an invalid number beside a valid one',
      [{ number: '677 23 45 12' }, { number: '12345' }],
      'number_invalid',
    ],
    [
      'six numbers',
      Array.from({ length: 6 }, (_, i) => ({ number: `+23769900000${i}` })),
      'too_many',
    ],
    [
      'a WhatsApp flag that is not yes or no',
      [{ number: '677 23 45 12', whatsapp: 'yes' }],
      'whatsapp_invalid',
    ],
  ])('refuses %s', (_what, phones, reason) => {
    expect(
      failureOf(
        parseContactFields({ name: 'Ada', roles: ['customer'], phones }, RULES),
      ),
    ).toEqual({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'phones',
      reason,
    });
  });
});

describe('email addresses', () => {
  it('keeps each address once, trimmed and in lower case', () => {
    expect(
      fields({ emails: [' Ada@Example.TEST ', 'orders@example.test'] }).emails,
    ).toEqual(['ada@example.test', 'orders@example.test']);
  });

  it.each([
    ['an address with no domain', ['ada@'], 'address_invalid'],
    ['an address with no @', ['ada.example.test'], 'address_invalid'],
    [
      'the same address twice in two cases',
      ['ada@example.test', 'ADA@example.test'],
      'repeated',
    ],
    [
      'six addresses',
      Array.from({ length: 6 }, (_, i) => `a${i}@example.test`),
      'too_many',
    ],
  ])('refuses %s', (_what, emails, reason) => {
    expect(
      failureOf(
        parseContactFields({ name: 'Ada', roles: ['customer'], emails }, RULES),
      ),
    ).toEqual({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'emails',
      reason,
    });
  });
});

describe('registration numbers', () => {
  it('keeps each kind once, the number trimmed and in capitals', () => {
    expect(
      fields({
        kind: 'organisation',
        taxIds: [{ key: 'tax_number', value: ' m0123 4567 ' }],
      }).taxIds,
    ).toEqual([{ key: 'tax_number', value: 'M0123 4567' }]);
  });

  it.each([
    [
      'a kind written as a sentence',
      [{ key: 'Tax Number', value: '1' }],
      'key_invalid',
    ],
    ['no number', [{ key: 'tax_number', value: '  ' }], 'value_required'],
    [
      'the same kind twice',
      [
        { key: 'tax_number', value: '1' },
        { key: 'tax_number', value: '2' },
      ],
      'repeated',
    ],
  ])('refuses %s', (_what, taxIds, reason) => {
    expect(
      failureOf(
        parseContactFields({ name: 'Ada', roles: ['supplier'], taxIds }, RULES),
      ),
    ).toEqual({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'taxIds',
      reason,
    });
  });
});

describe('an identity document', () => {
  const kyc = (overrides: Record<string, unknown> = {}) => ({
    documentType: 'national_id',
    documentNumber: ' ab123456 ',
    issuedOn: '2020-05-01',
    expiresOn: '2030-04-30',
    documentFileIds: ['file-1', 'file-1', 'file-2'],
    photoFileId: 'file-3',
    ...overrides,
  });

  it('is kept with its number in capitals and each scan once', () => {
    expect(fields({ kyc: kyc() }).kyc).toEqual({
      documentType: 'national_id',
      documentNumber: 'AB123456',
      issuedOn: '2020-05-01',
      expiresOn: '2030-04-30',
      documentFileIds: ['file-1', 'file-2'],
      photoFileId: 'file-3',
    });
  });

  it('needs only its kind and number', () => {
    expect(
      fields({ kyc: { documentType: 'passport', documentNumber: 'P1' } }).kyc,
    ).toEqual({
      documentType: 'passport',
      documentNumber: 'P1',
      issuedOn: null,
      expiresOn: null,
      documentFileIds: [],
      photoFileId: null,
    });
  });

  it.each([
    [
      'a kind the country’s pack does not list',
      { documentType: 'library_card' },
      'document_type_unknown',
    ],
    ['no number', { documentNumber: ' ' }, 'number_required'],
    ['a date that is not one', { issuedOn: '01/05/2020' }, 'date_invalid'],
    [
      'an expiry before the issue',
      { expiresOn: '2019-01-01' },
      'expires_before_issued',
    ],
    [
      'eleven scans',
      { documentFileIds: Array.from({ length: 11 }, (_, i) => `f${i}`) },
      'files_invalid',
    ],
    [
      'a scan id that is not one',
      { documentFileIds: ['../etc/passwd'] },
      'files_invalid',
    ],
  ])('is refused with %s', (_what, overrides, reason) => {
    expect(
      failureOf(
        parseContactFields(
          { name: 'Ada', roles: ['customer'], kyc: kyc(overrides) },
          RULES,
        ),
      ),
    ).toEqual({ code: CONTACT_ERRORS.FIELD_INVALID, field: 'kyc', reason });
  });

  it('never quotes a number or an address in a refusal', () => {
    const refusals = [
      parseContactFields(
        {
          name: 'Ada',
          roles: ['customer'],
          phones: [{ number: '+237 677 999 99' }],
        },
        RULES,
      ),
      parseContactFields(
        { name: 'Ada', roles: ['customer'], emails: ['secret-person@'] },
        RULES,
      ),
      parseContactFields(
        {
          name: 'Ada',
          roles: ['customer'],
          kyc: kyc({ documentType: 'x', documentNumber: 'ZZ998877' }),
        },
        RULES,
      ),
    ];
    const written = JSON.stringify(
      refusals.map((result) =>
        result.ok ? null : [result.error.message, result.error.details],
      ),
    );
    for (const secret of ['677', 'secret-person', 'ZZ998877']) {
      expect(written).not.toContain(secret);
    }
  });
});

describe('an edit', () => {
  it('reads only the fields it names, and refuses a field that does not exist', () => {
    expect(valueOf(patchOf({ attention: ' Accounts ' }))).toEqual({
      attention: 'Accounts',
    });
    expect(failureOf(patchOf({ balance: '100' }))).toEqual({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'balance',
      reason: 'unknown_field',
    });
    expect(failureOf(patchOf(['attention'])).reason).toBe('not_an_object');
  });

  it('changes what it names, stamps those fields with its time, and leaves the rest', () => {
    const before = contact();
    const {
      contact: after,
      changed,
      overruled,
    } = applyContactPatch(
      before,
      valueOf(patchOf({ attention: 'Accounts', notes: 'Pays cash.' })),
      T1,
    );
    expect(changed).toEqual(['attention', 'notes']);
    expect(overruled).toEqual([]);
    expect(after).toMatchObject({
      attention: 'Accounts',
      notes: 'Pays cash.',
      name: 'Ada Example',
    });
    expect(after.fieldTimes.attention).toBe(T1);
    expect(after.fieldTimes.name).toBe(T0);
  });

  it('keeps, field by field, the edit made last on its device, whatever order they arrive in', () => {
    const base = contact();
    // Device A, at 11:00, changes the attention line; device B, at 10:00,
    // changes it and the notes. B's edit arrives second.
    const a = applyContactPatch(base, { attention: 'Accounts' }, T2).contact;
    const b = applyContactPatch(
      a,
      { attention: 'Purchasing', notes: 'From B' },
      T1,
    );
    expect(b.contact).toMatchObject({ attention: 'Accounts', notes: 'From B' });
    expect(b.changed).toEqual(['notes']);
    expect(b.overruled).toEqual(['attention']);

    // The other order gives the same contact.
    const b2 = applyContactPatch(
      base,
      { attention: 'Purchasing', notes: 'From B' },
      T1,
    ).contact;
    const a2 = applyContactPatch(b2, { attention: 'Accounts' }, T2).contact;
    expect(a2).toEqual(b.contact);
  });

  it('changes nothing, and stamps nothing, when a field is asked to be what it is', () => {
    const before = contact({ attention: 'Accounts' });
    const edit = applyContactPatch(before, { attention: 'Accounts' }, T1);
    expect(edit).toEqual({ contact: before, changed: [], overruled: [] });
  });

  it('does not count as overruled an older edit that asked for what is there anyway', () => {
    const later = applyContactPatch(
      contact(),
      { attention: 'Accounts' },
      T2,
    ).contact;
    expect(
      applyContactPatch(later, { attention: 'Accounts' }, T1).overruled,
    ).toEqual([]);
  });

  it('treats every field the same way', () => {
    // Guards the list: a field added to a contact must be added to it too.
    expect([...CONTACT_FIELDS].sort()).toEqual(Object.keys(fields()).sort());
  });
});

describe('possible duplicates', () => {
  const existing = [
    contact(
      { name: 'Kemi Stores', phones: [{ number: '677 23 45 12' }] },
      'kemi',
    ),
    contact({ name: 'Bisi Trading', emails: ['bisi@example.test'] }, 'bisi'),
    contact(
      {
        name: 'Société Générale du Littoral',
        kind: 'organisation',
        taxIds: [{ key: 'tax_number', value: 'M01' }],
      },
      'sgl',
    ),
    contact({ name: 'Other', phones: [{ number: '699 00 00 01' }] }, 'other'),
  ];
  const candidate = (input: Record<string, unknown>) => fields(input);

  it('finds a contact with the same phone, email or registration number, or a name that reads the same', () => {
    expect(
      findPossibleDuplicates(
        existing,
        candidate({
          name: 'KEMI  stores!',
          phones: [{ number: '+237 677 234 512' }],
          emails: ['BISI@example.test'],
          taxIds: [{ key: 'tax_number', value: 'm01' }],
        }),
      ),
    ).toEqual([
      { contactId: 'kemi', reasons: ['phone', 'name'] },
      { contactId: 'bisi', reasons: ['email'] },
      { contactId: 'sgl', reasons: ['tax_id'] },
    ]);
  });

  it('reads names without accents, case or punctuation', () => {
    expect(nameKeyOf('Société  Générale-du Littoral')).toBe(
      'societe generale du littoral',
    );
    expect(
      findPossibleDuplicates(
        existing,
        candidate({ name: 'societe generale du littoral' }),
      ),
    ).toEqual([{ contactId: 'sgl', reasons: ['name'] }]);
  });

  it('finds nothing for a contact like no other, and does not match a contact with itself', () => {
    expect(
      findPossibleDuplicates(existing, candidate({ name: 'New Person' })),
    ).toEqual([]);
    expect(
      findPossibleDuplicates(existing, candidate({ name: 'Kemi Stores' }), {
        exceptId: 'kemi',
      }),
    ).toEqual([]);
  });

  it('does not match two registration numbers of different kinds', () => {
    expect(
      findPossibleDuplicates(
        existing,
        candidate({
          name: 'X',
          taxIds: [{ key: 'trade_register', value: 'M01' }],
        }),
      ),
    ).toEqual([]);
  });
});

describe('roles and archiving', () => {
  const both = () => contact({ roles: ['customer', 'supplier'] });

  it('lets a role go that nothing depends on, and keeps one something does', () => {
    expect(judgeRoleChange(both(), ['customer'], { rolesInUse: [] }).ok).toBe(
      true,
    );
    expect(
      judgeRoleChange(both(), ['customer'], { rolesInUse: ['customer'] }).ok,
    ).toBe(true);
    expect(
      failureOf(
        judgeRoleChange(both(), ['customer'], { rolesInUse: ['supplier'] }),
      ).code,
    ).toBe(CONTACT_ERRORS.ROLE_IN_USE);
  });

  it('archives a contact nothing depends on, and refuses one something does', () => {
    expect(valueOf(planArchive(both(), { rolesInUse: [] })).status).toBe(
      'ARCHIVED',
    );
    expect(
      failureOf(planArchive(both(), { rolesInUse: ['customer'] })).code,
    ).toBe(CONTACT_ERRORS.CONTACT_IN_USE);
  });

  it('changes nothing when an archived contact is archived again or an active one restored', () => {
    const archived = valueOf(planArchive(both(), { rolesInUse: [] }));
    expect(valueOf(planArchive(archived, { rolesInUse: ['customer'] }))).toBe(
      archived,
    );
    expect(planRestore(archived).status).toBe('ACTIVE');
    const active = both();
    expect(planRestore(active)).toBe(active);
  });
});

describe('where a contact is (ADR 0116)', () => {
  const HOME_ADDRESS = { line1: 'Street 1', city: 'Example Town' };

  it("is in the business's country unless it names another", () => {
    expect(fields().country).toBe(HOME);
    expect(fields({ country: ABROAD }).country).toBe(ABROAD);
  });

  it('writes its address the way its country does: parts trimmed, empty ones left out, in one order', () => {
    expect(
      fields({
        address: {
          region: 'north',
          city: ' Example Town ',
          area: '   ',
          line1: 'Street 1',
        },
      }).address,
    ).toEqual({ line1: 'Street 1', city: 'Example Town', region: 'north' });
    // Two readings of the same address agree, key for key.
    expect(
      JSON.stringify(
        fields({ address: { city: 'Example Town', line1: 'Street 1' } })
          .address,
      ),
    ).toBe(JSON.stringify(fields({ address: HOME_ADDRESS }).address));
    expect(fields({ address: { line1: '  ' } }).address).toBeNull();
  });

  it.each([
    [
      'a part its country does not show',
      { postalCode: 'AB1 2CD', city: 'Example Town' },
      ADDRESS_ERRORS.PART_UNKNOWN,
      'postalCode',
    ],
    [
      'a missing part its country requires',
      { line1: 'Street 1' },
      ADDRESS_ERRORS.PART_REQUIRED,
      'city',
    ],
    [
      'a region not on its list',
      { city: 'Example Town', region: 'east' },
      ADDRESS_ERRORS.OPTION_UNKNOWN,
      'region',
    ],
  ])('refuses %s, naming the part', (_what, address, code, part) => {
    const refusal = parseContactFields(
      { name: 'Ada Example', roles: ['customer'], address },
      RULES,
    );
    expect(refusal.ok).toBe(false);
    if (refusal.ok) return;
    expect(refusal.error.code).toBe(code);
    expect(isDomainError(refusal.error) && refusal.error.details['part']).toBe(
      part,
    );
  });

  it('takes, for a country without a pack, any part as free text', () => {
    expect(
      fields({
        country: ABROAD,
        address: { line1: '1 Example Road', postalCode: 'AB1 2CD' },
      }).address,
    ).toEqual({ line1: '1 Example Road', postalCode: 'AB1 2CD' });
  });

  it("reads a phone number typed without its code as its own country's", () => {
    // 555-01xx: a range North America keeps for fiction.
    const abroad = fields({
      country: ABROAD,
      phones: [{ number: '(202) 555-0100' }],
    });
    expect(abroad.phones[0]?.number).toBe('+12025550100');
    expect(
      failureOf(
        parseContactFields(
          {
            name: 'Ada Example',
            roles: ['customer'],
            phones: [{ number: '(202) 555-0100' }],
          },
          RULES,
        ),
      ).reason,
    ).toBe('number_invalid');
  });

  it("reads an edit's address in the country the edit names, or else the contact's", () => {
    const home = contact({ address: HOME_ADDRESS });
    expect(
      valueOf(
        patchOf(
          {
            country: ABROAD,
            address: { line1: '1 Example Road', postalCode: 'AB1 2CD' },
          },
          home,
        ),
      ).address,
    ).toEqual({ line1: '1 Example Road', postalCode: 'AB1 2CD' });
    expect(
      failureOf(patchOf({ address: { postalCode: 'AB1 2CD' } }, home)).code,
    ).toBe(ADDRESS_ERRORS.PART_UNKNOWN);
    expect(
      valueOf(
        patchOf(
          { phones: [{ number: '(202) 555-0100' }] },
          contact({ country: ABROAD }),
        ),
      ).phones,
    ).toEqual([{ number: '+12025550100', label: null, whatsapp: false }]);
  });

  it('reads in the generic format an edit made before the contact moved country on another device', () => {
    // At 11:00 another device moved the contact abroad. An edit made at
    // 10:00, offline, still writes the home country's address.
    const moved = applyContactPatch(contact(), { country: ABROAD }, T2).contact;
    expect(
      valueOf(
        patchOf(
          { address: { city: 'Example Town', region: 'north' } },
          moved,
          T1,
        ),
      ).address,
    ).toEqual({ city: 'Example Town', region: 'north' });
  });

  describe('moving it to another country', () => {
    const abroad = contact({
      country: ABROAD,
      address: { line1: '1 Example Road', postalCode: 'AB1 2CD' },
    });
    const move = (on: Contact, input: Record<string, unknown>, at = T1) =>
      checkAddressInCountry(
        applyContactPatch(on, valueOf(patchOf(input, on, at)), at),
        RULES,
        at,
      );

    it('refuses to keep an address the new country does not write that way, naming the part', () => {
      expect(failureOf(move(abroad, { country: HOME }))).toEqual({
        code: CONTACT_ERRORS.FIELD_INVALID,
        field: 'address',
        reason: 'not_in_country_format',
      });
      const refusal = move(abroad, { country: HOME });
      expect(
        !refusal.ok &&
          isDomainError(refusal.error) &&
          refusal.error.details['part'],
      ).toBe('postalCode');
    });

    it('moves it with the address sent in the new format, or with none', () => {
      expect(
        valueOf(move(abroad, { country: HOME, address: HOME_ADDRESS })).contact,
      ).toMatchObject({ country: HOME, address: HOME_ADDRESS });
      expect(
        valueOf(move(abroad, { country: HOME, address: null })).contact,
      ).toMatchObject({ country: HOME, address: null });
    });

    it('moves it when the address it has fits the new country too', () => {
      const home = contact({ address: HOME_ADDRESS });
      expect(valueOf(move(home, { country: ABROAD })).contact).toMatchObject({
        country: ABROAD,
        address: HOME_ADDRESS,
      });
    });

    it('does not refuse an edit made before another device changed the address', () => {
      // The address was changed at 11:00 on another device; the move was
      // made at 10:00 by someone who never saw that address.
      const late = applyContactPatch(
        contact({ country: ABROAD, address: { postalCode: 'AB1 2CD' } }),
        { address: { postalCode: 'ZZ9 9ZZ' } },
        T2,
      ).contact;
      expect(valueOf(move(late, { country: HOME })).contact.country).toBe(HOME);
    });
  });
});
