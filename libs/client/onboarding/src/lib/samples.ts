import { err, ok } from '@hk/platform/universal';
import type { CountrySetup } from './country-setup';

/**
 * Two invented countries for the tests and stories, in the shape of a
 * pack. Client libraries do not import packs, and code outside them names
 * no real country, so these use codes ISO 3166 keeps for private use (XA,
 * XB). One waits for its tax number until the first invoice, as Cameroon
 * does; the other asks for a province from the start, as the UAE asks for
 * the emirate.
 */
const letterDigitsLetter = (value: string) =>
  /^[A-Z]\d{12}[A-Z]$/u.test(value) ? ok(value) : err(new Error('invalid'));
const fifteenDigits = (value: string) =>
  /^\d{15}$/u.test(value) ? ok(value) : err(new Error('invalid'));

export const SAMPLE_NORTHLAND: CountrySetup = {
  code: 'XA',
  name: { en: 'Northland', fr: 'Pays du Nord' },
  currencies: { functional: ['XAF'] },
  fiscal: { defaultYearStartMonth: 1 },
  business: {
    legalForms: [
      {
        key: 'private_limited',
        name: { en: 'Private limited company', fr: 'Société privée' },
      },
      {
        key: 'sole',
        name: { en: 'Sole trader', fr: 'Entreprise individuelle' },
      },
    ],
    registrationFields: [
      {
        key: 'taxpayer',
        label: { en: 'Taxpayer number', fr: 'Numéro de contribuable' },
        required: true,
        requiredFrom: 'first_invoice',
        kind: 'text',
        sensitive: true,
        validate: letterDigitsLetter,
      },
      {
        key: 'register',
        label: { en: 'Trade register', fr: 'Registre du commerce' },
        required: false,
        kind: 'text',
      },
    ],
  },
};

export const SAMPLE_SOUTHLAND: CountrySetup = {
  code: 'XB',
  name: { en: 'Southland', fr: 'Pays du Sud' },
  currencies: { functional: ['AED'] },
  fiscal: { defaultYearStartMonth: 4 },
  business: {
    legalForms: [
      {
        key: 'limited_liability',
        name: {
          en: 'Limited liability company',
          fr: 'Société à responsabilité limitée',
        },
      },
    ],
    registrationFields: [
      {
        key: 'province',
        label: { en: 'Province', fr: 'Province' },
        required: true,
        kind: 'select',
        options: [
          { key: 'coast', label: { en: 'Coast', fr: 'Côte' } },
          { key: 'hills', label: { en: 'Hills', fr: 'Collines' } },
        ],
      },
      {
        key: 'vat',
        label: { en: 'VAT number', fr: 'Numéro de TVA' },
        required: false,
        kind: 'text',
        sensitive: true,
        validate: fifteenDigits,
      },
    ],
  },
};

export const SAMPLE_COUNTRIES = [SAMPLE_NORTHLAND, SAMPLE_SOUTHLAND] as const;
