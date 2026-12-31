import { COMMON_MESSAGES } from '../messages/common';
import {
  checkCatalogs,
  mergeCatalogs,
  messagesFor,
  type Catalogs,
} from './catalogs';

const catalogs = (parts: Partial<Catalogs>): Catalogs => ({
  en: {},
  fr: {},
  ar: {},
  ...parts,
});

describe('the catalogs', () => {
  it('finds nothing wrong with the shared words', () => {
    expect(checkCatalogs(COMMON_MESSAGES)).toEqual([]);
  });

  it('finds an id French lacks, but not one the Arabic scaffold lacks', () => {
    expect(
      checkCatalogs(catalogs({ en: { 'x.save': 'Save' }, fr: {}, ar: {} })),
    ).toEqual([{ language: 'fr', id: 'x.save', kind: 'missing' }]);
  });

  it('finds an id English does not have', () => {
    expect(
      checkCatalogs(catalogs({ en: {}, fr: {}, ar: { 'x.old': 'قديم' } })),
    ).toEqual([{ language: 'ar', id: 'x.old', kind: 'unknown_id' }]);
  });

  it('finds a message that is not ICU, in any language', () => {
    const problems = checkCatalogs(
      catalogs({
        en: { 'x.due': 'Due {date' },
        fr: { 'x.due': 'Dû le {date}' },
      }),
    );
    expect(problems.map(({ language, kind }) => [language, kind])).toEqual([
      ['en', 'not_icu'],
    ]);
  });

  it('finds a translation that drops or renames an argument or a tag', () => {
    expect(
      checkCatalogs(
        catalogs({
          en: {
            'x.paid': 'Paid {amount} on {date}',
            'x.count': '{count, plural, one {# invoice} other {# invoices}}',
            'x.terms': 'Read the <link>terms</link>',
          },
          fr: {
            'x.paid': 'Payé le {date}',
            'x.count': '{n, plural, one {# facture} other {# factures}}',
            'x.terms': 'Lisez les conditions',
          },
        }),
      ),
    ).toEqual([
      {
        language: 'fr',
        id: 'x.paid',
        kind: 'arguments_differ',
        expected: ['amount', 'date'],
        found: ['date'],
      },
      {
        language: 'fr',
        id: 'x.count',
        kind: 'arguments_differ',
        expected: ['count'],
        found: ['n'],
      },
      {
        language: 'fr',
        id: 'x.terms',
        kind: 'arguments_differ',
        expected: ['<link>'],
        found: [],
      },
    ]);
  });

  it('accepts a translation that orders its arguments its own way', () => {
    expect(
      checkCatalogs(
        catalogs({
          en: { 'x.paid': 'Paid {amount} on {date}' },
          fr: { 'x.paid': 'Le {date}, {amount} payés' },
        }),
      ),
    ).toEqual([]);
  });

  it('fills the gaps of the Arabic scaffold with English, and only those', () => {
    const shown = messagesFor(
      catalogs({
        en: { 'x.a': 'A', 'x.b': 'B' },
        fr: { 'x.a': 'A fr', 'x.b': 'B fr' },
        ar: { 'x.a': 'أ' },
      }),
      'ar',
    );
    expect(shown).toEqual({ 'x.a': 'أ', 'x.b': 'B' });
  });

  it('puts the libs together, refusing an id given twice', () => {
    const sales = catalogs({
      en: { 'sales.title': 'Sales' },
      fr: { 'sales.title': 'Ventes' },
    });
    const merged = mergeCatalogs(COMMON_MESSAGES, sales);
    expect(merged.fr['sales.title']).toBe('Ventes');
    expect(merged.en['common.cancel']).toBe('Cancel');
    expect(() => mergeCatalogs(sales, sales)).toThrow(
      'Message id given twice: sales.title',
    );
  });
});
