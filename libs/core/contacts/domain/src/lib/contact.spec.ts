import { COUNTRY_CODES } from '@hk/country-packs/kernel';
import { isDomainError, type Result } from '@hk/platform/universal';
import {
  CONTACT_FIELDS,
  applyContactPatch,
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

const RULES: ContactRules = {
  phoneRegion: HOME,
  documentTypes: ['national_id', 'passport'],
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

describe('the fields of a new contact', () => {
  it('needs only a name and a role, and fills the rest with nothing', () => {
    expect(fields()).toEqual({
      kind: 'person',
      name: 'Ada Example',
      roles: ['customer'],
      phones: [],
      emails: [],
      address: null,
      city: null,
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
      'an address of 301 characters',
      { address: 'a'.repeat(301) },
      'address',
      'too_long',
    ],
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
        address: '  Akwa,   Douala ',
        city: '   ',
        notes: '  Pays on Fridays.\n  Ask for Bisi.  ',
      }),
    ).toMatchObject({
      name: 'Kemi Stores',
      address: 'Akwa, Douala',
      city: null,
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
    expect(valueOf(parseContactPatch({ city: ' Douala ' }, RULES))).toEqual({
      city: 'Douala',
    });
    expect(failureOf(parseContactPatch({ balance: '100' }, RULES))).toEqual({
      code: CONTACT_ERRORS.FIELD_INVALID,
      field: 'balance',
      reason: 'unknown_field',
    });
    expect(failureOf(parseContactPatch(['city'], RULES)).reason).toBe(
      'not_an_object',
    );
  });

  it('changes what it names, stamps those fields with its time, and leaves the rest', () => {
    const before = contact();
    const {
      contact: after,
      changed,
      overruled,
    } = applyContactPatch(
      before,
      valueOf(
        parseContactPatch({ city: 'Douala', notes: 'Pays cash.' }, RULES),
      ),
      T1,
    );
    expect(changed).toEqual(['city', 'notes']);
    expect(overruled).toEqual([]);
    expect(after).toMatchObject({
      city: 'Douala',
      notes: 'Pays cash.',
      name: 'Ada Example',
    });
    expect(after.fieldTimes.city).toBe(T1);
    expect(after.fieldTimes.name).toBe(T0);
  });

  it('keeps, field by field, the edit made last on its device, whatever order they arrive in', () => {
    const base = contact();
    // Device A, at 11:00, changes the city; device B, at 10:00, changes the
    // city and the notes. B's edit arrives second.
    const a = applyContactPatch(base, { city: 'Douala' }, T2).contact;
    const b = applyContactPatch(a, { city: 'Yaoundé', notes: 'From B' }, T1);
    expect(b.contact).toMatchObject({ city: 'Douala', notes: 'From B' });
    expect(b.changed).toEqual(['notes']);
    expect(b.overruled).toEqual(['city']);

    // The other order gives the same contact.
    const b2 = applyContactPatch(
      base,
      { city: 'Yaoundé', notes: 'From B' },
      T1,
    ).contact;
    const a2 = applyContactPatch(b2, { city: 'Douala' }, T2).contact;
    expect(a2).toEqual(b.contact);
  });

  it('changes nothing, and stamps nothing, when a field is asked to be what it is', () => {
    const before = contact({ city: 'Douala' });
    const edit = applyContactPatch(before, { city: 'Douala' }, T1);
    expect(edit).toEqual({ contact: before, changed: [], overruled: [] });
  });

  it('does not count as overruled an older edit that asked for what is there anyway', () => {
    const later = applyContactPatch(contact(), { city: 'Douala' }, T2).contact;
    expect(applyContactPatch(later, { city: 'Douala' }, T1).overruled).toEqual(
      [],
    );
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
