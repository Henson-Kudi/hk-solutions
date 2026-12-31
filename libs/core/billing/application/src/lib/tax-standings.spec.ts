import { TAX_STANDING_ERRORS } from '@hk/core/billing/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  DomainError,
  err,
  isDomainError,
  ok,
  type Result,
} from '@hk/platform/universal';
import { BILLING_APP_ERRORS } from './billing';
import {
  createFixedBillingClock,
  createInMemoryBillingStore,
  createRecordingBillingAudit,
} from './in-memory';
import {
  TAX_STANDING_PERMISSIONS,
  TAX_STANDING_USE_CASES,
  createTaxStandings,
} from './tax-standings';

/** Every id and tax number here is invented. */
const NOW = '2027-01-10T08:00:00.000Z';
const NUMBER = 'P099912345678Z';
const STAFF = {
  staffId: '018f0000-0000-7000-8000-00000000a501',
  permissions: [TAX_STANDING_PERMISSIONS.manage],
};

/** Cameroon only, with a check that takes one number. */
const checkerOf = (country: string) =>
  country === 'CM'
    ? (value: string): Result<string> =>
        value.trim() === NUMBER
          ? ok(NUMBER)
          : err(new DomainError('TAX_ID_INVALID', 'Not valid.'))
    : null;

const setUp = () => {
  const store = createInMemoryBillingStore();
  const audit = createRecordingBillingAudit();
  const clock = createFixedBillingClock(NOW);
  const service = createTaxStandings({
    standings: store.taxStandings,
    checks: { checkerOf },
    unitOfWork: store.unitOfWork,
    clock,
    newId: sequentialIds(0x7a),
    audit,
  });
  return { store, audit, clock, service };
};

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('HK’s tax standings, as staff set them (ADR 0127)', () => {
  it('all need the server', () => {
    expect(
      Object.values(TAX_STANDING_USE_CASES).filter(
        (useCase) => useCase.offline,
      ),
    ).toEqual([]);
  });

  it('records a standing from now, and in the platform trail without HK’s tax number', async () => {
    const { service, audit } = setUp();

    const standing = await service.setTaxStanding({
      staff: STAFF,
      country: 'CM',
      kind: 'registered',
      taxNumber: ` ${NUMBER} `,
    });

    expect(standing).toMatchObject({
      country: 'CM',
      kind: 'registered',
      taxNumber: NUMBER,
      from: NOW,
      setBy: STAFF.staffId,
      setAt: NOW,
    });
    expect(
      await service.taxStandingsOf({ staff: STAFF, country: 'CM' }),
    ).toEqual([standing]);
    expect(audit.events).toEqual([
      {
        scope: null,
        actorId: STAFF.staffId,
        actorType: 'staff',
        action: 'create',
        entityType: 'core.tax_standing',
        entityId: standing.id,
        details: { country: 'CM', kind: 'registered', from: NOW },
      },
    ]);
    expect(JSON.stringify(audit.events)).not.toContain(NUMBER);
  });

  it('keeps every standing: a later one follows, the first stays', async () => {
    const { service } = setUp();
    const first = await service.setTaxStanding({
      staff: STAFF,
      country: 'CM',
      kind: 'not_liable',
    });
    const later = await service.setTaxStanding({
      staff: STAFF,
      country: 'CM',
      kind: 'by_customer',
      taxNumber: NUMBER,
      from: '2027-03-01T00:00:00.000Z',
    });

    expect(
      await service.taxStandingsOf({ staff: STAFF, country: 'CM' }),
    ).toEqual([first, later]);
  });

  it('refuses a second standing from the same instant, and records nothing for it', async () => {
    const { service, audit } = setUp();
    await service.setTaxStanding({
      staff: STAFF,
      country: 'CM',
      kind: 'not_liable',
    });

    expect(
      await codeOf(() =>
        service.setTaxStanding({
          staff: STAFF,
          country: 'CM',
          kind: 'reverse_charge',
        }),
      ),
    ).toBe(TAX_STANDING_ERRORS.EXISTS);
    expect(audit.events).toHaveLength(1);
  });

  it('refuses a staff member without the permission, to read or to set', async () => {
    const { service, audit } = setUp();
    const viewer = { ...STAFF, permissions: ['platform:tenants.view'] };

    expect(
      await codeOf(() =>
        service.setTaxStanding({
          staff: viewer,
          country: 'CM',
          kind: 'not_liable',
        }),
      ),
    ).toBe(BILLING_APP_ERRORS.ACCESS_DENIED);
    expect(
      await codeOf(() =>
        service.taxStandingsOf({ staff: viewer, country: 'CM' }),
      ),
    ).toBe(BILLING_APP_ERRORS.ACCESS_DENIED);
    expect(audit.events).toEqual([]);
  });

  it('refuses a country this deployment does not serve', async () => {
    const { service } = setUp();

    expect(
      await codeOf(() =>
        service.setTaxStanding({
          staff: STAFF,
          country: 'FR',
          kind: 'not_liable',
        }),
      ),
    ).toBe(TAX_STANDING_ERRORS.COUNTRY_NOT_SERVED);
    expect(
      await codeOf(() =>
        service.taxStandingsOf({ staff: STAFF, country: 'FR' }),
      ),
    ).toBe(TAX_STANDING_ERRORS.COUNTRY_NOT_SERVED);
  });

  it('refuses what the standing’s own checks refuse: a number the country does not take, a start in the past', async () => {
    const { service, store } = setUp();

    expect(
      await codeOf(() =>
        service.setTaxStanding({
          staff: STAFF,
          country: 'CM',
          kind: 'registered',
          taxNumber: 'P0000',
        }),
      ),
    ).toBe(TAX_STANDING_ERRORS.FIELD_INVALID);
    expect(
      await codeOf(() =>
        service.setTaxStanding({
          staff: STAFF,
          country: 'CM',
          kind: 'not_liable',
          from: '2027-01-01T00:00:00.000Z',
        }),
      ),
    ).toBe(TAX_STANDING_ERRORS.FIELD_INVALID);
    expect(
      await store.unitOfWork.system(() => store.taxStandings.standingsOf('CM')),
    ).toEqual([]);
  });
});
