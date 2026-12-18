import {
  parseEmailAddress,
  parseLocalPhoneNumber,
} from '@hk/core/comms/domain';
import {
  parseAddress,
  type Address,
  type AddressFormat,
  type AddressPart,
} from '@hk/country-packs/kernel';
import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { TENANCY_ERRORS } from './errors';
import type { SettingDefinition } from './settings';

/**
 * How to reach a business and where to find it (ADR 0114, ADR 0115): its
 * address, phone, email, website and opening hours.
 *
 * They are a setting, so they resolve the way every setting does: what the
 * business set, then what a branch set for itself instead. A branch may
 * have its own address, phone and hours; email and website are the
 * business's alone. A branch that sets nothing shows the business's.
 *
 * The address is checked against the country's format, which is why the
 * definition is made per business: the pack says which parts there are.
 */

/** The setting's key. */
export const DETAILS_SETTING_KEY = 'core.details';

export const DETAILS_RULES = {
  /** Opening periods in one day: a morning, a lunch break, an evening. */
  periodsPerDay: 4,
  websiteMaxLength: 200,
} as const;

/** The days of the week, Monday first (ISO 8601). */
export const WEEKDAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/**
 * One stretch of a day the doors are open, in the business's own time
 * zone: "08:00" to "12:30". "24:00" closes at midnight. A period does not
 * run past midnight: a bar open until 02:00 on Friday is open from 00:00
 * to 02:00 on Saturday as well.
 */
export interface OpeningPeriod {
  opens: string;
  closes: string;
}

/**
 * Opening hours for a week. A day with no periods, or not listed, is a day
 * the business is closed.
 */
export type OpeningHours = Partial<Record<Weekday, OpeningPeriod[]>>;

export interface BusinessDetails {
  address: Address | null;
  /** E.164. */
  phone: string | null;
  email: string | null;
  /** With its scheme: "https://example.com". */
  website: string | null;
  hours: OpeningHours | null;
}

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(TENANCY_ERRORS.DETAILS_INVALID, 'A detail is not valid.', {
    // The field and why, never the value: these are contact details.
    details: { field, reason },
  });

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const isTime = (value: unknown, allowMidnight: boolean): value is string =>
  typeof value === 'string' &&
  (TIME.test(value) || (allowMidnight && value === '24:00'));

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks opening hours and returns them in canonical form: days in week
 * order, each day's periods in time order.
 */
export const parseOpeningHours = (input: unknown): Result<OpeningHours> => {
  if (!isObject(input)) return err(invalid('hours', 'invalid'));
  const hours: OpeningHours = {};
  for (const key of Object.keys(input)) {
    if (!WEEKDAYS.some((day) => day === key)) {
      return err(invalid('hours', 'unknown_day'));
    }
  }
  for (const day of WEEKDAYS) {
    const value = input[day];
    if (value === undefined) continue;
    if (!Array.isArray(value)) return err(invalid('hours', 'invalid'));
    if (value.length > DETAILS_RULES.periodsPerDay) {
      return err(invalid('hours', 'too_many'));
    }
    const periods: OpeningPeriod[] = [];
    for (const item of value as unknown[]) {
      if (
        !isObject(item) ||
        Object.keys(item).some((key) => key !== 'opens' && key !== 'closes') ||
        !isTime(item['opens'], false) ||
        !isTime(item['closes'], true)
      ) {
        return err(invalid('hours', 'invalid'));
      }
      const period = { opens: item['opens'], closes: item['closes'] };
      // "HH:MM" text sorts as the times do.
      if (period.opens >= period.closes) {
        return err(invalid('hours', 'closes_before_opens'));
      }
      periods.push(period);
    }
    periods.sort((a, b) => (a.opens < b.opens ? -1 : 1));
    for (let i = 1; i < periods.length; i += 1) {
      const before = periods[i - 1] as OpeningPeriod;
      if ((periods[i] as OpeningPeriod).opens < before.closes) {
        return err(invalid('hours', 'overlapping'));
      }
    }
    hours[day] = periods;
  }
  return ok(hours);
};

const WEBSITE =
  /^https?:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?([/?#][^\s]*)?$/i;

/**
 * Checks a website and returns it with its scheme and host in lower case.
 * One typed without a scheme ("example.com") is taken as https.
 */
export const parseWebsite = (input: unknown): Result<string> => {
  if (typeof input !== 'string') return err(invalid('website', 'invalid'));
  const value = input.trim();
  if (value.length === 0 || value.length > DETAILS_RULES.websiteMaxLength) {
    return err(invalid('website', 'invalid'));
  }
  const full = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  if (!WEBSITE.test(full) || full.length > DETAILS_RULES.websiteMaxLength) {
    return err(invalid('website', 'invalid'));
  }
  const schemeEnd = full.indexOf('://') + 3;
  const rest = full.slice(schemeEnd);
  const hostEnd = rest.search(/[/?#]/);
  const host = hostEnd === -1 ? rest : rest.slice(0, hostEnd);
  const tail = hostEnd === -1 ? '' : rest.slice(hostEnd);
  return ok(
    `${full.slice(0, schemeEnd).toLowerCase()}${host.toLowerCase()}${tail}`,
  );
};

/**
 * The details setting for a business in a country.
 *
 * `addressFormat` is the country's (addressFormatFor), and `phoneRegion`
 * the business's country, for a number typed without its code.
 */
export const businessDetailsSetting = (input: {
  addressFormat: AddressFormat;
  phoneRegion: string;
}): SettingDefinition<BusinessDetails> => ({
  key: DETAILS_SETTING_KEY,
  defaults: {
    address: null,
    phone: null,
    email: null,
    website: null,
    hours: null,
  },
  parse: (changes) => {
    const out: Partial<BusinessDetails> = {};
    for (const [field, value] of Object.entries(changes)) {
      switch (field) {
        case 'address': {
          const address = parseAddress(input.addressFormat, value);
          if (!address.ok) return address;
          // To have no address of its own, the field is cleared with null.
          if (address.value === null) return err(invalid(field, 'empty'));
          out.address = address.value;
          break;
        }
        case 'phone': {
          const phone = parseLocalPhoneNumber(value, input.phoneRegion);
          if (!phone.ok) return err(invalid(field, 'invalid'));
          out.phone = phone.value;
          break;
        }
        case 'email': {
          const email = parseEmailAddress(value);
          if (!email.ok) return err(invalid(field, 'invalid'));
          out.email = email.value;
          break;
        }
        case 'website': {
          const website = parseWebsite(value);
          if (!website.ok) return website;
          out.website = website.value;
          break;
        }
        case 'hours': {
          const hours = parseOpeningHours(value);
          if (!hours.ok) return hours;
          out.hours = hours.value;
          break;
        }
        default:
          // applySettingPatch refuses an unknown field first; this is the
          // definition keeping its own promise.
          return err(invalid('?', 'unknown_field'));
      }
    }
    return ok(out);
  },
  businessOnly: ['email', 'website'],
  permission: 'business:update',
});

/**
 * The address a screen starts from when the business has none yet: the
 * parts the country's format takes from the legal details (ADR 0114), such
 * as the UAE's emirate. Null when there is nothing to start from.
 */
export const addressPrefill = (
  format: AddressFormat,
  registration: Readonly<Record<string, string>>,
): Address | null => {
  const address: Address = {};
  for (const [part, fieldKey] of Object.entries(format.prefill ?? {})) {
    const value = fieldKey === undefined ? undefined : registration[fieldKey];
    if (value !== undefined && value !== '') {
      address[part as AddressPart] = value;
    }
  }
  return Object.keys(address).length === 0 ? null : address;
};
