import {
  TEST_PACK_COUNTRIES,
  createTestBusinessPack,
} from '@hk/core/tenancy/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, localizedText, ok } from '@hk/platform/universal';
import { createBusinesses } from './businesses';
import { countryRequirements } from './countries';
import {
  createInMemoryTenancyStore,
  createRecordingBusinessAccess,
} from './in-memory';
import { createLegalChangePreview } from './legal-change';
import type { BusinessScope } from './ports';

// Every name, number and id in this file is invented.

describe('what a change to the legal details will do', () => {
  const packs = { find: () => ok(createTestBusinessPack()) };
  const registration = { tax_id: '123456', regime: 'small' };
  let store: ReturnType<typeof createInMemoryTenancyStore>;
  let scope: BusinessScope;

  beforeEach(async () => {
    store = createInMemoryTenancyStore();
    const { business } = await createBusinesses({
      ...store,
      packs,
      access: createRecordingBusinessAccess(),
      clock: new FixedClock('2026-12-12T09:00:00.000Z'),
      newId: sequentialIds(),
    }).createBusiness({
      userId: '018f0000-0000-7000-8000-0000000000a1',
      country: TEST_PACK_COUNTRIES[0] as string,
      name: 'Ada Shop',
      legalName: 'Ada Shop Ltd',
      legalForm: 'ltd',
      registration,
    });
    scope = { tenantId: business.tenantId, businessId: business.id };
  });

  const preview = (changes: object) =>
    createLegalChangePreview({ ...store, packs })(scope, changes);

  it('names what changes, and never a registration number', async () => {
    const change = await preview({
      legalName: 'Ada Stores',
      legalForm: 'sole',
      registration: { tax_id: '654321', regime: 'small', reg_no: 'R-1' },
    });
    expect(change).toEqual({
      businessName: 'Ada Shop',
      legalName: 'Ada Stores',
      legalForm: localizedText('Sole trader', 'Entrepreneur'),
      registration: [
        localizedText('Tax id', 'Identifiant fiscal'),
        localizedText('Register number', 'Numéro de registre'),
      ],
    });
    expect(JSON.stringify(change)).not.toMatch(/654321|123456|R-1/);
  });

  it('says when the legal name is taken away', async () => {
    expect(await preview({ legalName: null })).toEqual({
      businessName: 'Ada Shop',
      legalName: null,
      registration: [],
    });
  });

  it.each([
    ['the same details', { legalForm: 'ltd', registration }],
    ['a change that will be refused', { registration: { tax_id: '1' } }],
  ])('says nothing changes for %s', async (_what, changes) => {
    expect(await preview(changes)).toEqual({
      businessName: 'Ada Shop',
      registration: [],
    });
  });

  it('is null for a business that is not there', async () => {
    scope = { ...scope, businessId: '018f0000-0000-7000-8000-0000000000ff' };
    expect(await preview({ legalName: 'Ada Stores' })).toBeNull();
  });
});

describe('what a country asks of a business', () => {
  it('is what its pack says, without the pack’s own checks', () => {
    const name = localizedText('Testland', 'Pays d’essai');
    const [country, ...others] = countryRequirements({
      all: () => [{ ...createTestBusinessPack(), name }],
    });
    expect(others).toEqual([]);
    expect(country).toMatchObject({
      name,
      currencies: ['XTS', 'XXX'],
      timeZones: ['Africa/Douala', 'Asia/Dubai'],
      fiscalYearStartMonth: 7,
      legalForms: [{ key: 'ltd' }, { key: 'sole' }],
    });
    expect(country?.registrationFields).toEqual([
      {
        key: 'tax_id',
        label: localizedText('Tax id', 'Identifiant fiscal'),
        required: true,
        requiredFrom: 'start',
        kind: 'text',
        options: [],
        sensitive: true,
      },
      expect.objectContaining({ key: 'reg_no', required: false }),
      expect.objectContaining({
        key: 'regime',
        kind: 'select',
        sensitive: false,
        options: [
          { key: 'small', label: localizedText('Small', 'Petit') },
          { key: 'standard', label: localizedText('Standard', 'Normal') },
        ],
      }),
    ]);
  });
});
