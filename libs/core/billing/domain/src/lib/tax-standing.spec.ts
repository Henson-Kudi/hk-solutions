import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import {
  TAX_STANDING_ERRORS,
  parseTaxStanding,
  standingAt,
  type TaxStanding,
} from './tax-standing';

/** Every tax number here is invented. */
const NOW = '2027-01-10T08:00:00.000Z';
const GOOD = 'P099912345678Z';

/** As a pack's validator answers: the number trimmed, or a refusal that never quotes it. */
const taxNumberOf = (value: string): Result<string> =>
  value.trim() === GOOD
    ? ok(GOOD)
    : err(new DomainError('TAX_ID_INVALID', 'The tax number is not valid.'));

const parse = (input: Record<string, unknown>) =>
  parseTaxStanding(
    { country: 'CM', ...input } as Parameters<typeof parseTaxStanding>[0],
    { now: NOW, taxNumberOf },
  );

const refusedFor = (input: Record<string, unknown>) => {
  const read = parse(input);
  if (read.ok) return 'accepted';
  expect(read.error.code).toBe(TAX_STANDING_ERRORS.FIELD_INVALID);
  return read.error.details;
};

describe('HK’s tax standing in a country (ADR 0127)', () => {
  describe('as staff send it', () => {
    it('takes a registration with HK’s tax number, in the pack’s form, from now when no date is given', () => {
      expect(parse({ kind: 'registered', taxNumber: ` ${GOOD} ` })).toEqual(
        ok({ country: 'CM', kind: 'registered', taxNumber: GOOD, from: NOW }),
      );
    });

    it('takes a later date', () => {
      const from = '2027-02-01T00:00:00.000Z';
      expect(
        parse({ kind: 'by_customer', taxNumber: GOOD, from }),
      ).toMatchObject({ ok: true, value: { from } });
    });

    it('takes the kinds under which HK is not registered without a tax number', () => {
      for (const kind of ['reverse_charge', 'not_liable']) {
        expect(parse({ kind })).toEqual(
          ok({ country: 'CM', kind, taxNumber: null, from: NOW }),
        );
      }
    });

    it('needs HK’s tax number when HK is registered, and the country’s check must take it', () => {
      for (const kind of ['registered', 'by_customer']) {
        expect(refusedFor({ kind })).toEqual({
          field: 'taxNumber',
          reason: 'required',
        });
        expect(refusedFor({ kind, taxNumber: '  ' })).toEqual({
          field: 'taxNumber',
          reason: 'required',
        });
        expect(refusedFor({ kind, taxNumber: 'P0000' })).toEqual({
          field: 'taxNumber',
          reason: 'invalid',
        });
      }
    });

    it('refuses a tax number for a kind under which HK is not registered', () => {
      expect(refusedFor({ kind: 'not_liable', taxNumber: GOOD })).toEqual({
        field: 'taxNumber',
        reason: 'not_for_this_kind',
      });
    });

    it('never starts before now: a charge already issued keeps its treatment', () => {
      expect(
        refusedFor({ kind: 'not_liable', from: '2027-01-10T07:59:59.999Z' }),
      ).toEqual({ field: 'from', reason: 'in_the_past' });
      expect(refusedFor({ kind: 'not_liable', from: 'tomorrow' })).toEqual({
        field: 'from',
        reason: 'invalid',
      });
    });

    it('refuses an unknown kind or country', () => {
      expect(refusedFor({ kind: 'exempt' })).toEqual({
        field: 'kind',
        reason: 'invalid',
      });
      expect(refusedFor({ kind: 'not_liable', country: 'Cameroon' })).toEqual({
        field: 'country',
        reason: 'invalid',
      });
    });

    it('never quotes the tax number in a refusal', () => {
      const read = parse({ kind: 'registered', taxNumber: 'P0000SECRET' });
      expect(JSON.stringify(read)).not.toContain('P0000SECRET');
    });
  });

  describe('in effect at a moment', () => {
    const standing = (
      from: string,
      kind: TaxStanding['kind'],
    ): TaxStanding => ({
      id: from,
      country: 'CM',
      kind,
      taxNumber: kind === 'not_liable' ? null : GOOD,
      from,
      setBy: 'staff-1',
      setAt: NOW,
    });
    const first = standing('2027-01-10T08:00:00.000Z', 'not_liable');
    const second = standing('2027-03-01T00:00:00.000Z', 'registered');

    it('is none before the first: HK charges no tax', () => {
      expect(
        standingAt([first, second], '2027-01-01T00:00:00.000Z'),
      ).toBeNull();
      expect(standingAt([], NOW)).toBeNull();
    });

    it('is the one with the latest start not after it, in any order', () => {
      expect(standingAt([second, first], '2027-02-15T00:00:00.000Z')).toBe(
        first,
      );
      expect(standingAt([second, first], '2027-03-01T00:00:00.000Z')).toBe(
        second,
      );
      expect(standingAt([first, second], '2028-01-01T00:00:00.000Z')).toBe(
        second,
      );
    });
  });
});
