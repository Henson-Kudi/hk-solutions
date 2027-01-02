import type {
  CountryCode,
  CountryPack,
  FieldDef,
} from '@hk/country-packs/kernel';
import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { TENANCY_ERRORS } from './errors';

/**
 * Tenancy: who subscribes, and the businesses they run.
 *
 *   Account (the "tenant")   the subscriber: a person or a group
 *     └─ Business            one legal entity: a country, a currency, one
 *                            chart of accounts, one fiscal year
 *          └─ Branch         a location (added in a later part)
 *
 * A group with companies in two countries holds two businesses under one
 * account. Everything that depends on the country is asked of the country's
 * pack: nothing here checks a country code.
 */
export const TENANCY_RULES = {
  nameMinLength: 2,
  nameMaxLength: 80,
  legalNameMaxLength: 120,
  /** Businesses one account can hold. A plan may allow fewer. */
  maxBusinessesPerTenant: 20,
  /** Accounts one person can own. */
  maxTenantsPerOwner: 5,
  /** The longest value of a registration field. */
  registrationValueMaxLength: 100,
} as const;

/** The subscriber. Its businesses share one bill and one owner. */
export interface Tenant {
  id: string;
  name: string;
  /** The person who opened the account and answers for it. */
  ownerUserId: string;
  /** How many businesses the account holds. */
  businessCount: number;
  /** ISO 8601 instant. */
  createdAt: string;
}

/**
 *   SETUP    being set up by its owner; nobody else may enter
 *   ACTIVE   open to its members
 */
export const BUSINESS_STATUSES = ['SETUP', 'ACTIVE'] as const;

export type BusinessStatus = (typeof BUSINESS_STATUSES)[number];

/**
 * The set-up steps that must be finished before a business opens to its
 * members: it needs a chart of accounts to post to, and products to use.
 */
export const BUSINESS_SETUP_STEPS = ['chart', 'products'] as const;

export type BusinessSetupStep = (typeof BUSINESS_SETUP_STEPS)[number];

export const ACCOUNTING_BASES = ['accrual', 'cash'] as const;

export type AccountingBasis = (typeof ACCOUNTING_BASES)[number];

/** What a business is, as its owner states it. */
export interface BusinessIdentity {
  /** The name it trades under. */
  name: string;
  /** The name on its registration, when it differs. */
  legalName: string | null;
  /** A key from the country pack's legal forms: "sarl", "llc". */
  legalForm: string;
  /** The currency its books are kept in. */
  currency: string;
  /**
   * The IANA time zone its days are counted in: "Africa/Douala". It says
   * what "today" is for the business, and where its fiscal and billing
   * periods begin and end.
   */
  timeZone: string;
  /** 1 for January to 12 for December. */
  fiscalYearStartMonth: number;
  /** How its reports are drawn up: as earned, or as paid. */
  accountingBasis: AccountingBasis;
  /**
   * What the country asks for: NIU and tax regime, or TRN and emirate. Keyed
   * by the pack's field keys. Some of these are ID numbers: they are never
   * put in an error, a log or an audit event.
   */
  registration: Readonly<Record<string, string>>;
}

export interface Business extends BusinessIdentity {
  id: string;
  tenantId: string;
  country: CountryCode;
  status: BusinessStatus;
  /** The set-up steps finished so far, in the order of BUSINESS_SETUP_STEPS. */
  setupStepsDone: readonly BusinessSetupStep[];
  /** ISO 8601 instant. */
  createdAt: string;
  version: number;
}

/** The parts of a country pack a business's identity is checked against. */
export type BusinessPack = Pick<
  CountryPack,
  | 'code'
  | 'currencies'
  | 'timeZones'
  | 'fiscal'
  | 'business'
  | 'address'
  | 'products'
>;

const fail = (
  code: string,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { details });

const clean = (input: unknown): string =>
  typeof input === 'string'
    ? input
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

/** A business's or an account's name: one line, 2 to 80 characters. */
export const parseTenancyName = (
  input: unknown,
  maxLength: number = TENANCY_RULES.nameMaxLength,
): Result<string> => {
  const name = clean(input);
  const length = Array.from(name).length;
  return length >= TENANCY_RULES.nameMinLength && length <= maxLength
    ? ok(name)
    : err(
        fail(
          TENANCY_ERRORS.NAME_INVALID,
          `A name is ${TENANCY_RULES.nameMinLength} to ${maxLength} characters.`,
        ),
      );
};

const invalidRegistration = (
  field: string,
  reason: 'required' | 'unknown_field' | 'invalid' | 'not_an_option',
): DomainError =>
  fail(
    TENANCY_ERRORS.REGISTRATION_INVALID,
    'A registration detail is missing or not valid.',
    // The key of the field and why. Never the value.
    { field, reason },
  );

/**
 * Checks the registration details against what the country asks for, and
 * returns them in canonical form. Every field required to start must be
 * there (one required before the first invoice may wait, ADR 0139), every
 * value must pass the pack's own check, and nothing the pack does not ask
 * for is kept.
 */
export const parseRegistration = (
  input: unknown,
  fields: readonly FieldDef[],
): Result<Record<string, string>> => {
  const given =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  for (const key of Object.keys(given)) {
    if (!fields.some((field) => field.key === key)) {
      // The key came from outside, so it is not echoed either.
      return err(invalidRegistration('?', 'unknown_field'));
    }
  }
  const registration: Record<string, string> = {};
  for (const field of fields) {
    const raw = given[field.key];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') {
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        return err(invalidRegistration(field.key, 'invalid'));
      }
      if (field.required && (field.requiredFrom ?? 'start') === 'start')
        return err(invalidRegistration(field.key, 'required'));
      continue;
    }
    if (value.length > TENANCY_RULES.registrationValueMaxLength) {
      return err(invalidRegistration(field.key, 'invalid'));
    }
    if (field.kind === 'select') {
      if (!(field.options ?? []).some((option) => option.key === value)) {
        return err(invalidRegistration(field.key, 'not_an_option'));
      }
      registration[field.key] = value;
      continue;
    }
    if (field.validate) {
      const checked = field.validate(value);
      // The pack's own error is not passed on: only that the field failed.
      if (!checked.ok) return err(invalidRegistration(field.key, 'invalid'));
      registration[field.key] = checked.value;
    } else {
      registration[field.key] = value;
    }
  }
  return ok(registration);
};

/**
 * The required fields a business does not have yet, by key: those it could
 * start without, asked for before its first invoice (ADR 0139), and any
 * the country added since.
 */
export const missingRegistration = (
  registration: Readonly<Record<string, string>>,
  fields: readonly FieldDef[],
): string[] =>
  fields
    .filter((field) => field.required && !registration[field.key])
    .map((field) => field.key);

/** A business of the same person's, as sharedRegistrationNumbers compares it. */
export interface RegisteredBusiness {
  readonly businessId: string;
  readonly name: string;
  readonly registration: Readonly<Record<string, string>>;
}

/** An ID number another of the person's businesses already has. */
export interface SharedRegistrationNumber {
  /** The field's key: "niu". Never its value. */
  readonly field: string;
  readonly businessId: string;
  readonly businessName: string;
}

/**
 * Which ID numbers (the pack's sensitive text fields) another of the same
 * person's businesses already has. Numbers are never unique across
 * merchants; within one person's own businesses a repeat is most often a
 * second shop that should be a branch, so the person is warned, never
 * refused (decided 2026-12-02, ADR 0139). Both sides in canonical form.
 */
export const sharedRegistrationNumbers = (
  registration: Readonly<Record<string, string>>,
  others: readonly RegisteredBusiness[],
  fields: readonly FieldDef[],
): SharedRegistrationNumber[] => {
  const shared: SharedRegistrationNumber[] = [];
  for (const { field, value } of registrationNumbers(registration, fields)) {
    for (const other of others) {
      if (other.registration[field] === value) {
        shared.push({
          field,
          businessId: other.businessId,
          businessName: other.name,
        });
      }
    }
  }
  return shared;
};

/** One ID number of a business: the field's key and its canonical value. */
export interface RegistrationNumber {
  readonly field: string;
  readonly value: string;
}

/**
 * The ID numbers a registration holds: the values of the pack's sensitive
 * text fields (NIU, RCCM, TRN), in the pack's order, leaving out the empty
 * ones. What is compared for a number used twice (ADR 0139, ADR 0141).
 */
export const registrationNumbers = (
  registration: Readonly<Record<string, string>>,
  fields: readonly FieldDef[],
): RegistrationNumber[] =>
  fields
    .filter((field) => field.kind === 'text' && field.sensitive === true)
    .flatMap((field) => {
      const value = registration[field.key];
      return value ? [{ field: field.key, value }] : [];
    });

/** What a person fills in to describe a business. Everything is from outside. */
export interface BusinessIdentityInput {
  name?: unknown;
  legalName?: unknown;
  legalForm?: unknown;
  /** Left out: the country's default currency. */
  currency?: unknown;
  /** Left out: the country's default time zone. */
  timeZone?: unknown;
  /** Left out: the country's usual start of the fiscal year. */
  fiscalYearStartMonth?: unknown;
  /** Left out: accrual. */
  accountingBasis?: unknown;
  registration?: unknown;
}

/**
 * Checks a business's identity against its country's pack, and fills in the
 * country's defaults for what was left out.
 */
export const parseBusinessIdentity = (
  input: BusinessIdentityInput,
  pack: BusinessPack,
): Result<BusinessIdentity> => {
  const name = parseTenancyName(input.name);
  if (!name.ok) return name;

  let legalName: string | null = null;
  if (clean(input.legalName) !== '') {
    const parsed = parseTenancyName(
      input.legalName,
      TENANCY_RULES.legalNameMaxLength,
    );
    if (!parsed.ok) return parsed;
    legalName = parsed.value;
  }

  const legalForm = pack.business.legalForms.find(
    (form) => form.key === input.legalForm,
  );
  if (!legalForm) {
    return err(
      fail(
        TENANCY_ERRORS.LEGAL_FORM_INVALID,
        'Choose one of the legal forms of the country.',
      ),
    );
  }

  const currency =
    input.currency === undefined || input.currency === null
      ? pack.currencies.functional[0]
      : pack.currencies.functional.find((code) => code === input.currency);
  if (currency === undefined) {
    return err(
      fail(
        TENANCY_ERRORS.CURRENCY_INVALID,
        'A business in this country cannot keep its books in that currency.',
      ),
    );
  }

  const timeZone =
    input.timeZone === undefined || input.timeZone === null
      ? pack.timeZones[0]
      : pack.timeZones.find((zone) => zone === input.timeZone);
  if (timeZone === undefined) {
    return err(
      fail(
        TENANCY_ERRORS.TIME_ZONE_INVALID,
        'Choose one of the time zones of the country.',
      ),
    );
  }

  const month =
    input.fiscalYearStartMonth === undefined ||
    input.fiscalYearStartMonth === null
      ? pack.fiscal.defaultYearStartMonth
      : input.fiscalYearStartMonth;
  if (
    typeof month !== 'number' ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return err(
      fail(
        TENANCY_ERRORS.FISCAL_YEAR_INVALID,
        'The fiscal year starts in a month from 1 (January) to 12 (December).',
      ),
    );
  }

  const basis =
    input.accountingBasis === undefined || input.accountingBasis === null
      ? 'accrual'
      : ACCOUNTING_BASES.find((item) => item === input.accountingBasis);
  if (basis === undefined) {
    return err(
      fail(
        TENANCY_ERRORS.ACCOUNTING_BASIS_INVALID,
        'The accounting basis is accrual or cash.',
      ),
    );
  }

  const registration = parseRegistration(
    input.registration,
    pack.business.registrationFields,
  );
  if (!registration.ok) return registration;

  return ok({
    name: name.value,
    legalName,
    legalForm: legalForm.key,
    currency,
    timeZone,
    fiscalYearStartMonth: month,
    accountingBasis: basis,
    registration: registration.value,
  });
};

export const isBusinessSetupStep = (
  value: unknown,
): value is BusinessSetupStep =>
  typeof value === 'string' &&
  (BUSINESS_SETUP_STEPS as readonly string[]).includes(value);

/** Whether every set-up step is finished. */
export const isSetupComplete = (done: readonly BusinessSetupStep[]): boolean =>
  BUSINESS_SETUP_STEPS.every((step) => done.includes(step));

/**
 * The business after a set-up step is finished. Finishing the last one
 * opens the business to its members. Finishing a step twice changes
 * nothing, and an open business stays open.
 */
export const withSetupStepDone = (
  business: Pick<Business, 'status' | 'setupStepsDone'>,
  step: BusinessSetupStep,
): Pick<Business, 'status' | 'setupStepsDone'> => {
  const done = BUSINESS_SETUP_STEPS.filter(
    (item) => item === step || business.setupStepsDone.includes(item),
  );
  return {
    setupStepsDone: done,
    status:
      business.status === 'ACTIVE' || isSetupComplete(done)
        ? 'ACTIVE'
        : 'SETUP',
  };
};

/**
 * Whether a person may enter a business. While it is being set up only its
 * owner may: there is no chart to post to yet, and half-configured products
 * must not be used.
 */
export const mayEnterBusiness = (
  business: Pick<Business, 'status'>,
  person: { isOwner: boolean },
): boolean => business.status === 'ACTIVE' || person.isOwner;

/**
 * The fields of an identity that may no longer change, given the business
 * as it stands. The currency never changes: the books are in it. The time
 * zone, the fiscal year and the accounting basis are fixed once set-up is
 * finished, because periods and reports are built on them.
 */
export const lockedIdentityChanges = (
  business: Business,
  next: BusinessIdentity,
): string[] => {
  const locked: string[] = [];
  if (next.currency !== business.currency) locked.push('currency');
  if (business.status === 'ACTIVE') {
    if (next.timeZone !== business.timeZone) locked.push('timeZone');
    if (next.fiscalYearStartMonth !== business.fiscalYearStartMonth) {
      locked.push('fiscalYearStartMonth');
    }
    if (next.accountingBasis !== business.accountingBasis) {
      locked.push('accountingBasis');
    }
  }
  return locked;
};
