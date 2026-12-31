import { amount, choice, decimal, FORM_RULE, optionalChoice } from './schemas';

/** The rule each issue breaks, by its marker or its Zod code. */
const rulesOf = (result: {
  success: boolean;
  error?: { issues: readonly unknown[] };
}) =>
  (result.error?.issues ?? []).map((issue) => {
    const { code, params } = issue as {
      code: string;
      params?: Record<string, unknown>;
    };
    return params?.[FORM_RULE] ?? code;
  });

describe('decimal', () => {
  it('takes a decimal string and keeps it a string', () => {
    expect(decimal().parse(' 1500.50 ')).toBe('1500.50');
  });

  it('refuses an empty box as missing, not as a bad number', () => {
    expect(rulesOf(decimal().safeParse(''))).toEqual(['too_small']);
  });

  it('refuses text that is not a decimal string', () => {
    expect(rulesOf(decimal().safeParse('1,500'))).toEqual(['number']);
    expect(rulesOf(decimal().safeParse('1e3'))).toEqual(['number']);
  });

  it('counts decimals without the trailing zeros', () => {
    const schema = decimal({ scale: 2 });
    expect(schema.safeParse('10.250').success).toBe(true);
    expect(rulesOf(schema.safeParse('10.255'))).toEqual(['decimals']);
  });

  it('compares bounds as decimals, past what a JS number holds', () => {
    const schema = decimal({ max: '12345678901234567.88' });
    expect(schema.safeParse('12345678901234567.88').success).toBe(true);
    expect(rulesOf(schema.safeParse('12345678901234567.89'))).toEqual([
      'atMost',
    ]);
  });

  it('tells "at least" from "more than"', () => {
    expect(decimal({ min: '0' }).safeParse('0').success).toBe(true);
    expect(rulesOf(decimal({ min: '0' }).safeParse('-0.01'))).toEqual([
      'atLeast',
    ]);
    expect(rulesOf(decimal({ moreThan: '0' }).safeParse('0'))).toEqual([
      'moreThan',
    ]);
    expect(decimal({ moreThan: '0' }).safeParse('0.01').success).toBe(true);
  });
});

describe('amount', () => {
  it('allows the decimals of the currency only', () => {
    expect(amount('XAF').safeParse('1500').success).toBe(true);
    expect(rulesOf(amount('XAF').safeParse('1500.5'))).toEqual(['decimals']);
    expect(amount('AED').safeParse('10.25').success).toBe(true);
    expect(rulesOf(amount('AED').safeParse('10.255'))).toEqual(['decimals']);
  });

  it('refuses a currency code that is not one', () => {
    expect(() => amount('xaf')).toThrow();
  });
});

describe('choice', () => {
  it('needs a pick, and gives its id', () => {
    expect(choice().parse('customer-1')).toBe('customer-1');
    expect(rulesOf(choice().safeParse(null))).toEqual(['invalid_type']);
  });

  it('may be left empty when optional', () => {
    expect(optionalChoice().parse(null)).toBeNull();
  });
});
