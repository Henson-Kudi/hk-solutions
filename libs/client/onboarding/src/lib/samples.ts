import { fakeChartFromTemplate } from '@hk/client/data-client';
import type { AccountView, OfferView } from '@hk/contracts/core-api';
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
        ownership: 'company',
      },
      {
        key: 'sole',
        name: { en: 'Sole trader', fr: 'Entreprise individuelle' },
        ownership: 'sole',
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
  // Its tills, banks and wallets sit beneath 571, 521 and 552.
  chart: {
    templates: [
      {
        accounts: [
          { code: '52', subtype: 'BANK' },
          {
            code: '521',
            subtype: 'BANK',
            parentCode: '52',
            systemRole: 'bank.main',
          },
          { code: '55', subtype: 'MOBILE_MONEY' },
          {
            code: '552',
            subtype: 'MOBILE_MONEY',
            parentCode: '55',
            systemRole: 'mobile_money.main',
          },
          { code: '57', subtype: 'CASH' },
          {
            code: '571',
            subtype: 'CASH',
            parentCode: '57',
            systemRole: 'cash.main',
          },
          { code: '24', type: 'ASSET', subtype: 'FIXED_ASSET' },
          {
            code: '244',
            type: 'ASSET',
            subtype: 'FIXED_ASSET',
            parentCode: '24',
          },
          { code: '63', type: 'EXPENSE', subtype: 'OPERATING' },
          {
            code: '6324',
            type: 'EXPENSE',
            subtype: 'OPERATING',
            parentCode: '63',
          },
          {
            code: '6328',
            type: 'EXPENSE',
            subtype: 'OPERATING',
            parentCode: '63',
          },
          { code: '10', type: 'EQUITY', subtype: 'CAPITAL' },
          {
            code: '101',
            type: 'EQUITY',
            subtype: 'CAPITAL',
            parentCode: '10',
            systemRole: 'equity.capital',
          },
          {
            code: '103',
            type: 'EQUITY',
            subtype: 'CAPITAL',
            parentCode: '10',
            systemRole: 'equity.owner_capital',
          },
          { code: '12', type: 'EQUITY', subtype: 'RETAINED_EARNINGS' },
          {
            code: '121',
            type: 'EQUITY',
            subtype: 'RETAINED_EARNINGS',
            parentCode: '12',
            systemRole: 'equity.retained_earnings',
          },
          { code: '16', type: 'LIABILITY', subtype: 'BORROWINGS' },
          {
            code: '162',
            type: 'LIABILITY',
            subtype: 'BORROWINGS',
            parentCode: '16',
          },
          { code: '31', type: 'ASSET', subtype: 'INVENTORY' },
          {
            code: '311',
            type: 'ASSET',
            subtype: 'INVENTORY',
            parentCode: '31',
            systemRole: 'inventory.goods',
          },
          { code: '44', type: 'LIABILITY', subtype: 'TAX' },
          { code: '441', type: 'LIABILITY', subtype: 'TAX', parentCode: '44' },
          { code: '41', type: 'ASSET', subtype: 'AR' },
          {
            code: '411',
            type: 'ASSET',
            subtype: 'AR',
            parentCode: '41',
            systemRole: 'receivables.trade',
          },
          { code: '60', type: 'EXPENSE', subtype: 'PURCHASES' },
          {
            code: '601',
            type: 'EXPENSE',
            subtype: 'PURCHASES',
            parentCode: '60',
            systemRole: 'expense.purchases.goods',
          },
          { code: '70', type: 'INCOME', subtype: 'SALES' },
          {
            code: '701',
            type: 'INCOME',
            subtype: 'SALES',
            parentCode: '70',
            systemRole: 'income.sales.goods',
          },
          { code: '64', type: 'EXPENSE', subtype: 'TAXES' },
          { code: '6468', type: 'EXPENSE', subtype: 'TAXES', parentCode: '64' },
        ],
      },
    ],
    codePattern: /^[1-9]\d+$/u,
    startingCosts: [
      {
        key: 'registration',
        name: { en: 'Registration duties', fr: "Droits d'enregistrement" },
        hint: {
          en: 'Registering the statutes',
          fr: 'Enregistrement des statuts',
        },
        accountCode: '6468',
      },
      {
        key: 'legal',
        name: {
          en: 'Notary and legal fees',
          fr: 'Frais de notaire et honoraires',
        },
        hint: { en: 'Notary, lawyer', fr: 'Notaire, avocat' },
        accountCode: '6324',
      },
      {
        key: 'equipment',
        name: { en: 'Equipment', fr: 'Matériel' },
        hint: { en: 'Bought to keep', fr: 'Acheté pour durer' },
        accountCode: '244',
      },
    ],
  },
  payments: [
    { key: 'cash', name: { en: 'Cash', fr: 'Espèces' }, kind: 'cash' },
    {
      key: 'sunrise_pay',
      name: { en: 'Sunrise Pay', fr: 'Sunrise Pay' },
      kind: 'mobile_money',
    },
    {
      key: 'lake_wallet',
      name: { en: 'Lake Wallet', fr: 'Portefeuille du Lac' },
      kind: 'mobile_money',
    },
  ],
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
        ownership: 'company',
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
  // No wallets here, and codes of four digits: tills beneath 1110, banks beneath 1210.
  chart: {
    templates: [
      {
        accounts: [
          { code: '1100', subtype: 'CASH' },
          {
            code: '1110',
            subtype: 'CASH',
            parentCode: '1100',
            systemRole: 'cash.main',
          },
          { code: '1200', subtype: 'BANK' },
          {
            code: '1210',
            subtype: 'BANK',
            parentCode: '1200',
            systemRole: 'bank.main',
          },
        ],
      },
    ],
    codePattern: /^[1-5]\d{3}$/u,
    startingCosts: [],
  },
  payments: [
    { key: 'cash', name: { en: 'Cash', fr: 'Espèces' }, kind: 'cash' },
    { key: 'card', name: { en: 'Card', fr: 'Carte' }, kind: 'card' },
  ],
};

export const SAMPLE_COUNTRIES = [SAMPLE_NORTHLAND, SAMPLE_SOUTHLAND] as const;

/**
 * A business's chart as core lists it once its books are set up from a
 * sample country's template. What the screens' fakes start from.
 */
export function sampleChart(country: CountrySetup): AccountView[] {
  return fakeChartFromTemplate(country.chart.templates[0]?.accounts ?? []);
}

/**
 * What a business of a sample country is offered: invented prices, in
 * francs of no minor unit, a 30-day trial and two months free a year.
 * Point of sale in beta; no Payroll, as a country may not have it yet.
 */
export const SAMPLE_OFFER: OfferView = {
  currency: 'XAF',
  base: { monthly: '5000', included: { users: 2, branches: 1 } },
  products: [
    { key: 'accounting', status: 'AVAILABLE', monthly: '9000', included: {} },
    { key: 'sales', status: 'AVAILABLE', monthly: '10000', included: {} },
    { key: 'purchases', status: 'AVAILABLE', monthly: '6000', included: {} },
    {
      key: 'inventory',
      status: 'AVAILABLE',
      monthly: '8000',
      included: { warehouses: 1 },
    },
    { key: 'pos', status: 'BETA', monthly: '7000', included: { users: 1 } },
    { key: 'hr', status: 'AVAILABLE', monthly: '6000', included: {} },
  ],
  bundles: [
    {
      key: 'retail',
      products: ['sales', 'inventory', 'pos'],
      discountPercent: '10',
    },
  ],
  meters: { users: [{ upTo: null, unitPrice: '1500' }] },
  yearlyMonthsCharged: 10,
  trialDays: 30,
};
