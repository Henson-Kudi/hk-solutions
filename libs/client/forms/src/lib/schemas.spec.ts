import {
  amount,
  choice,
  code,
  day,
  decimal,
  FORM_RULE,
  optionalAmount,
  optionalChoice,
  phone,
} from './schemas';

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

describe('optional amount', () => {
  it('keeps an empty box as nothing, and checks a figure as amount does', () => {
    const balance = optionalAmount('XAF', { min: '0' });
    expect(balance.parse('  ')).toBe('');
    expect(balance.parse('1500')).toBe('1500');
    expect(rulesOf(balance.safeParse('15.5'))).toEqual(['decimals']);
    expect(rulesOf(balance.safeParse('-1'))).toEqual(['atLeast']);
    expect(rulesOf(balance.safeParse('abc'))).toEqual(['number']);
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

describe('day', () => {
  it('keeps the ISO day, and needs a whole one', () => {
    expect(day().parse('2027-01-02')).toBe('2027-01-02');
    expect(rulesOf(day().safeParse(null))).toEqual(['invalid_type']);
    expect(rulesOf(day().safeParse('2/1/2027'))).toEqual(['invalid_format']);
  });

  it('keeps to its first and last days, which are allowed', () => {
    const range = day({ min: '2026-01-01', max: '2027-01-02' });
    expect(range.parse('2027-01-02')).toBe('2027-01-02');
    expect(range.parse('2026-01-01')).toBe('2026-01-01');
    expect(rulesOf(range.safeParse('2027-01-03'))).toEqual(['dayNotAfter']);
    expect(rulesOf(range.safeParse('2025-12-31'))).toEqual(['dayNotBefore']);
  });
});

describe('phone', () => {
  const problemOf = (value: string) =>
    (
      phone().safeParse(value).error?.issues[0] as
        { params?: { problem?: string } } | undefined
    )?.params?.problem;

  // Made-up numbers, in ranges the countries use.
  it('takes a number core would take, as E.164', () => {
    expect(phone().parse('+237671234567')).toBe('+237671234567');
    expect(phone().parse('+971501234567')).toBe('+971501234567');
  });

  it('refuses an empty field as missing', () => {
    expect(rulesOf(phone().safeParse(''))).toEqual(['too_small']);
  });

  it('names what is wrong', () => {
    expect(rulesOf(phone().safeParse('+2376712'))).toEqual(['phone']);
    expect(problemOf('+2376712')).toBe('too_short');
    expect(problemOf('+2376712345678901')).toBe('too_long');
    expect(problemOf('+237999999999')).toBe('invalid');
    expect(problemOf('671234567')).toBe('no_country');
  });
});

describe('code', () => {
  it('takes all the digits, and nothing short or mixed', () => {
    expect(code().safeParse('123456').success).toBe(true);
    expect(code().safeParse('12345').success).toBe(false);
    expect(code().safeParse('12345a').success).toBe(false);
    expect(code(8).safeParse('12345678').success).toBe(true);
  });
});
