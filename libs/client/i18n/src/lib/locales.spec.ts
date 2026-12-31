import { applyLocale, directionOf, languageOf, matchLocale } from './locales';

describe('the languages', () => {
  it('reads the language of a locale tag, region or not', () => {
    expect(languageOf('fr-CM')).toBe('fr');
    expect(languageOf('ar-AE')).toBe('ar');
    expect(languageOf('en')).toBe('en');
    expect(languageOf('de-DE')).toBeNull();
    expect(languageOf('not a tag')).toBeNull();
  });

  it('keeps the first asked-for locale it speaks, region and all, else English', () => {
    expect(matchLocale(['de-DE', 'fr-cm', 'en'])).toBe('fr-CM');
    expect(matchLocale(['ar-AE'])).toBe('ar-AE');
    expect(matchLocale(['de', 'es'])).toBe('en');
    expect(matchLocale([])).toBe('en');
  });

  it('runs Arabic right to left and the rest left to right', () => {
    expect(directionOf('ar-AE')).toBe('rtl');
    expect(directionOf('fr-CM')).toBe('ltr');
    expect(directionOf('xx')).toBe('ltr');
  });

  it('sets the language and direction of a document root', () => {
    const root = { lang: '', dir: '' };
    applyLocale(root, 'ar-AE');
    expect(root).toEqual({ lang: 'ar-AE', dir: 'rtl' });
    applyLocale(root, 'fr-CM');
    expect(root).toEqual({ lang: 'fr-CM', dir: 'ltr' });
  });
});
