import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { chargeTaxOf, type StandardTax } from './charge-tax';
import { CHARGE_ERRORS, issueCharge } from './charges';
import type { TaxStanding } from './tax-standing';

/**
 * ⚑ Money path: the tax on HK's charges (ADR 0128). Written before the
 * code and merged with each test the code must make pass marked
 * `it.failing`. The code PR turns each into `it` and changes nothing else
 * here.
 *
 * A Cameroon business pays 23 000 francs a month, before tax. The pack's
 * standard tax on it is faked as 4 428 francs: the pack's own tests cover
 * its rates and rounding. Every id and number is invented.
 */

const ISSUED = '2027-03-10T09:00:00.000Z';
const NET = '23000';
const STANDARD: StandardTax = { amount: '4428', taxCode: 'TVA_STD' };

const standing = (
  kind: TaxStanding['kind'],
  from = '2027-01-01T00:00:00.000Z',
  id = `standing-${kind}`,
): TaxStanding => ({
  id,
  country: 'CM',
  kind,
  taxNumber:
    kind === 'registered' || kind === 'by_customer' ? 'M099912345678Z' : null,
  from,
  setBy: 'staff-1',
  setAt: '2027-01-01T00:00:00.000Z',
});

/** The pack's answer, counting how often it was asked. */
const pack = (answer: Result<StandardTax> = ok(STANDARD)) => {
  const asked = { times: 0 };
  return {
    asked,
    standardTax: () => {
      asked.times += 1;
      return answer;
    },
  };
};

const taxFor = (
  standings: readonly TaxStanding[],
  customerHasTaxNumber = false,
  rates = pack(),
) =>
  chargeTaxOf({
    standings,
    issuedAt: ISSUED,
    customerHasTaxNumber,
    standardTax: rates.standardTax,
  });

describe('the tax on a charge (ADR 0128)', () => {
  describe('which treatment applies', () => {
    it('none while no standing is in effect: the charge costs its price, as before', () => {
      const rates = pack();
      expect(taxFor([], false, rates)).toEqual(ok(null));
      expect(
        taxFor(
          [standing('registered', '2027-03-10T09:00:00.001Z')],
          false,
          rates,
        ),
      ).toEqual(ok(null));
      expect(rates.asked.times).toBe(0);
    });

    it.failing('registered: the standard tax, as the pack works it out', () => {
      expect(taxFor([standing('registered')])).toEqual(
        ok({
          treatment: 'standard',
          standingId: 'standing-registered',
          taxCode: 'TVA_STD',
          amount: '4428',
        }),
      );
    });

    it.failing(
      'by customer: reverse charge for a business with a tax number, the standard tax for one without',
      () => {
        const rates = pack();
        expect(taxFor([standing('by_customer')], true, rates)).toEqual(
          ok({
            treatment: 'reverse_charge',
            standingId: 'standing-by_customer',
            taxCode: null,
            amount: '0',
          }),
        );
        expect(rates.asked.times).toBe(0);
        expect(taxFor([standing('by_customer')], false)).toEqual(
          ok({
            treatment: 'standard',
            standingId: 'standing-by_customer',
            taxCode: 'TVA_STD',
            amount: '4428',
          }),
        );
      },
    );

    it.failing(
      'reverse charge and not liable: no tax charged, the treatment recorded, the pack not asked',
      () => {
        const rates = pack();
        for (const kind of ['reverse_charge', 'not_liable'] as const) {
          expect(taxFor([standing(kind)], false, rates)).toEqual(
            ok({
              treatment: kind,
              standingId: `standing-${kind}`,
              taxCode: null,
              amount: '0',
            }),
          );
        }
        expect(rates.asked.times).toBe(0);
      },
    );

    it.failing(
      'the standing in effect at the issue: the latest that started by then, not one that starts later',
      () => {
        const standings = [
          standing('registered', '2027-01-01T00:00:00.000Z', 'first'),
          standing('not_liable', '2027-03-10T09:00:00.000Z', 'second'),
          standing('registered', '2027-04-01T00:00:00.000Z', 'third'),
        ];
        expect(taxFor(standings)).toMatchObject({
          ok: true,
          value: { treatment: 'not_liable', standingId: 'second' },
        });
      },
    );

    it.failing(
      'refuses when the pack has no rate for the day: never issued without the tax HK owes',
      () => {
        const gap = new DomainError(
          'RATE_NOT_IN_EFFECT',
          'No rate covers the date.',
          {
            kind: 'invariant',
          },
        );
        const read = taxFor([standing('registered')], false, pack(err(gap)));
        expect(read.ok).toBe(false);
        expect(!read.ok && read.error.code).toBe('RATE_NOT_IN_EFFECT');
      },
    );
  });

  describe('a charge issued with it', () => {
    const issue = (
      tax: Parameters<typeof issueCharge>[0]['tax'],
      credit = '0',
      currency = 'XAF',
    ) =>
      issueCharge({
        id: 'charge-1',
        kind: 'renewal',
        currency,
        amount: currency === 'XAF' ? NET : '230.00',
        tax,
        credit,
        collection: 'manual',
        issuedAt: ISSUED,
        expiresAt: '2027-03-24T09:00:00.000Z',
      });
    const standard = {
      treatment: 'standard' as const,
      standingId: 'standing-registered',
      taxCode: 'TVA_STD',
      amount: '4428',
    };

    it('without a tax costs its price, and carries none', () => {
      const read = issue(null);
      expect(read.ok && read.value.charge).toMatchObject({
        amount: NET,
        due: NET,
      });
      expect(read.ok && 'tax' in read.value.charge).toBe(false);
    });

    it.failing(
      'adds the tax on top: the total is the price and the tax, and that is due',
      () => {
        const read = issue(standard);
        expect(read.ok && read.value.charge).toMatchObject({
          amount: NET,
          tax: { ...standard, total: '27428' },
          creditApplied: '0',
          due: '27428',
          status: 'OPEN',
        });
      },
    );

    it.failing(
      'takes credit off the total, and is paid at once when credit covers it',
      () => {
        const part = issue(standard, '5000');
        expect(part.ok && part.value.charge).toMatchObject({
          creditApplied: '5000',
          due: '22428',
        });
        const whole = issue(standard, '30000');
        expect(whole.ok && whole.value).toMatchObject({
          charge: { creditApplied: '27428', due: '0', status: 'PAID' },
          creditLeft: '2572',
        });
      },
    );

    it.failing('records a reverse charge with nothing added', () => {
      const reverse = {
        treatment: 'reverse_charge' as const,
        standingId: 'standing-by_customer',
        taxCode: null,
        amount: '0',
      };
      const read = issue(reverse);
      expect(read.ok && read.value.charge).toMatchObject({
        tax: { ...reverse, total: NET },
        due: NET,
      });
    });

    it.failing(
      'refuses a tax not in the currency’s minor units, negative, or charged under a treatment that charges none',
      () => {
        for (const [tax, currency] of [
          [{ ...standard, amount: '4428.5' }, 'XAF'],
          [{ ...standard, amount: '44.281' }, 'AED'],
          [{ ...standard, amount: '-1' }, 'XAF'],
          [{ ...standard, treatment: 'reverse_charge' as const }, 'XAF'],
        ] as const) {
          const read = issue(tax, '0', currency);
          expect([read.ok, !read.ok && read.error.code]).toEqual([
            false,
            CHARGE_ERRORS.FIELD_INVALID,
          ]);
        }
      },
    );
  });
});
