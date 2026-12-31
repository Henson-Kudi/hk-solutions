import { formatDecimalInput, parseDecimalInput } from './decimal-input';

// Intl puts narrow or plain no-break spaces between French groups.
const spaced = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('parseDecimalInput', () => {
  it.each([
    ['1 500,50', '1500.50'],
    ['1\u202f500,50', '1500.50'],
    ['1500.5', '1500.5'],
    ['1.234,5', '1234.5'],
    ['1.234.567', '1234567'],
    ['-12,5', '-12.5'],
    ['\u221212', '-12'],
    [',5', '0.5'],
  ])('reads %s in French as %s', (typed, meant) => {
    expect(parseDecimalInput(typed, 'fr-CM')).toBe(meant);
  });

  it.each([
    ['1,500.50', '1500.50'],
    ['1,234,567', '1234567'],
    ['1500', '1500'],
    ['.5', '0.5'],
    ['5.', '5'],
    ['007', '7'],
    ['-0.25', '-0.25'],
  ])('reads %s in English as %s', (typed, meant) => {
    expect(parseDecimalInput(typed, 'en')).toBe(meant);
  });

  it('reads Arabic-Indic digits and the Arabic marks', () => {
    expect(
      parseDecimalInput('\u0661\u066c\u0662\u0663\u0664\u066b\u0665', 'ar-AE'),
    ).toBe('1234.5');
    expect(parseDecimalInput('\u06f1\u06f2', 'ar-AE')).toBe('12');
    expect(parseDecimalInput('\u200f12.5', 'ar-AE')).toBe('12.5');
  });

  it('keeps every digit of an amount too big for a JS number', () => {
    expect(parseDecimalInput('12 345 678 901 234 567,89', 'fr')).toBe(
      '12345678901234567.89',
    );
  });

  it.each([
    ['', 'en'],
    ['   ', 'en'],
    ['abc', 'en'],
    ['1,5', 'en'],
    ['12,34', 'en'],
    ['1,2,3', 'fr'],
    ['1.2.3,4,5', 'fr'],
    ['1-2', 'en'],
    ['1e5', 'en'],
  ])('refuses %j in %s', (typed, locale) => {
    expect(parseDecimalInput(typed, locale)).toBeNull();
  });
});

describe('formatDecimalInput', () => {
  it('writes the groups the locale uses and keeps the typed decimals', () => {
    expect(spaced(formatDecimalInput('1500.50', 'fr-CM'))).toBe('1 500,50');
    expect(formatDecimalInput('1234567.5', 'en')).toBe('1,234,567.5');
    expect(formatDecimalInput('1500', 'en')).toBe('1,500');
  });

  it('keeps every digit of a long amount', () => {
    expect(formatDecimalInput('12345678901234567.89', 'en')).toBe(
      '12,345,678,901,234,567.89',
    );
  });

  it('reads back what it wrote, in every language', () => {
    for (const locale of ['en', 'fr-CM', 'ar-AE']) {
      for (const value of ['0', '1500.50', '-42.125', '1234567']) {
        expect(
          parseDecimalInput(formatDecimalInput(value, locale), locale),
        ).toBe(value);
      }
    }
  });

  it('leaves text that is not a number as it is', () => {
    expect(formatDecimalInput('abc', 'en')).toBe('abc');
  });
});
