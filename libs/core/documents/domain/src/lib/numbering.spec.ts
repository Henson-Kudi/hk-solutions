import { isDomainError, type Result } from '@hk/platform/universal';
import {
  deviceCodeOf,
  nextDeviceNumber,
  parseDeviceKey,
  parseLeaseSize,
  provisionalNumber,
} from './devices';
import { DOCUMENT_ERRORS } from './errors';
import {
  defaultSeriesOf,
  judgeReset,
  parseCancelReason,
  parseDocumentDate,
  parseDocumentType,
  parseFormat,
  periodOf,
  renderNumber,
  typeCodeOf,
  type LegalRule,
} from './numbering';

/** The error's code, field and reason, or the value. */
const outcome = <T>(result: Result<T>): T | string => {
  if (result.ok) return result.value;
  const error = result.error;
  return isDomainError(error)
    ? [error.code, error.details?.['field'], error.details?.['reason']]
        .filter(Boolean)
        .join(' ')
    : 'not a domain error';
};

const NEVER = { resets: 'never', branchSeries: false } as const;
const INVOICES: LegalRule = {
  documentType: 'sales.invoice',
  gapFree: true,
  resets: 'never',
};
const BY_FISCAL_YEAR: LegalRule = {
  documentType: 'sales.invoice',
  gapFree: true,
  resets: 'fiscal_year',
};

describe('a series format', () => {
  it('is read trimmed and in capitals', () => {
    expect(
      outcome(
        parseFormat('  inv-{yyyy}-{#####} ', {
          resets: 'yearly',
          branchSeries: false,
        }),
      ),
    ).toBe('INV-{YYYY}-{#####}');
    expect(
      outcome(
        parseFormat('F/{BR}.{MM}_{###}', {
          resets: 'never',
          branchSeries: true,
        }),
      ),
    ).toBe('F/{BR}.{MM}_{###}');
  });

  it.each([
    [undefined, NEVER, 'required'],
    ['   ', NEVER, 'required'],
    [`${'A'.repeat(36)}{###}`, NEVER, 'too_long'],
    ['INV-{##}', NEVER, 'sequence_digits'],
    ['INV-{###########}', NEVER, 'sequence_digits'],
    ['INV', NEVER, 'one_sequence'],
    ['{###}-{###}', NEVER, 'one_sequence'],
    ['INV {###}', NEVER, 'invalid'],
    ['INV-{DD}-{###}', NEVER, 'invalid'],
    ['INV-{{###}}', NEVER, 'invalid'],
    ['FACTURÉ-{###}', NEVER, 'invalid'],
    [
      'INV-{MM}-{###}',
      { resets: 'yearly', branchSeries: false },
      'year_required',
    ],
    [
      'INV-{YYYY}-{###}',
      { resets: 'never', branchSeries: true },
      'branch_required',
    ],
  ] as const)('%j is refused (%j): %s', (format, series, reason) => {
    expect(outcome(parseFormat(format, series))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} format ${reason}`,
    );
  });

  it('accepts the length limit exactly, and two-digit years for a yearly series', () => {
    expect(outcome(parseFormat(`${'A'.repeat(35)}{###}`, NEVER))).toBe(
      `${'A'.repeat(35)}{###}`,
    );
    expect(
      outcome(
        parseFormat('R{YY}{###}', { resets: 'yearly', branchSeries: false }),
      ),
    ).toBe('R{YY}{###}');
    expect(outcome(parseFormat('R{##########}', NEVER))).toBe('R{##########}');
  });
});

describe('rendering a number', () => {
  const parts = { date: '2026-03-15', branchCode: 'AKWA', sequence: 42 };

  it('fills every token from the document', () => {
    expect(renderNumber('INV-{BR}-{YYYY}-{MM}-{#####}', parts)).toBe(
      'INV-AKWA-2026-03-00042',
    );
    expect(renderNumber('R{YY}/{###}', parts)).toBe('R26/042');
  });

  it('grows the sequence past its digits rather than cut it', () => {
    expect(renderNumber('Q-{###}', { ...parts, sequence: 1234 })).toBe(
      'Q-1234',
    );
  });

  it('counts per year only for a yearly series', () => {
    expect(periodOf('yearly', '2026-12-31')).toBe('2026');
    expect(periodOf('never', '2026-12-31')).toBe('');
  });
});

describe('the series a business starts with', () => {
  it('number invoices and credit notes in one sequence that never restarts', () => {
    expect(defaultSeriesOf('sales.invoice', INVOICES)).toEqual({
      format: 'INV-{######}',
      resets: 'never',
    });
    expect(defaultSeriesOf('sales.credit_note', null)).toEqual({
      format: 'CN-{######}',
      resets: 'never',
    });
  });

  it('restart other known types each year', () => {
    expect(defaultSeriesOf('purchases.order', null)).toEqual({
      format: 'PO-{YYYY}-{#####}',
      resets: 'yearly',
    });
  });

  it('keep a legal type to what the law says, even one usually restarting', () => {
    const receipts: LegalRule = { ...INVOICES, documentType: 'sales.receipt' };
    expect(defaultSeriesOf('sales.receipt', receipts)).toEqual({
      format: 'REC-{######}',
      resets: 'never',
    });
    expect(defaultSeriesOf('sales.invoice', BY_FISCAL_YEAR)).toEqual({
      format: 'INV-{YYYY}-{######}',
      resets: 'yearly',
    });
  });

  it('give a type HK does not know a code from its last word', () => {
    expect(typeCodeOf('stock.transfer_note')).toBe('TRA');
    expect(typeCodeOf('hr.ab')).toBe('ABX');
    expect(defaultSeriesOf('stock.transfer_note', null)).toEqual({
      format: 'TRA-{YYYY}-{#####}',
      resets: 'yearly',
    });
    expect(
      defaultSeriesOf('stock.transfer_note', {
        ...INVOICES,
        documentType: 'stock.transfer_note',
      }),
    ).toEqual({
      format: 'TRA-{######}',
      resets: 'never',
    });
  });
});

describe('restarting a series', () => {
  it('is free unless the law says', () => {
    expect(outcome(judgeReset('yearly', null))).toBe(true);
    expect(outcome(judgeReset('never', null))).toBe(true);
  });

  it('follows the law when it says', () => {
    expect(outcome(judgeReset('never', INVOICES))).toBe(true);
    expect(outcome(judgeReset('yearly', INVOICES))).toBe(
      `${DOCUMENT_ERRORS.SERIES_LEGAL} resets_never`,
    );
    expect(outcome(judgeReset('yearly', BY_FISCAL_YEAR))).toBe(true);
    expect(outcome(judgeReset('never', BY_FISCAL_YEAR))).toBe(
      `${DOCUMENT_ERRORS.SERIES_LEGAL} resets_yearly`,
    );
  });
});

describe('what a document is numbered with', () => {
  it('a type of dotted lower-case words', () => {
    expect(outcome(parseDocumentType('sales.credit_note'))).toBe(
      'sales.credit_note',
    );
    for (const value of [
      'invoice',
      'Sales.Invoice',
      'sales.',
      '.invoice',
      'sales.invoice2',
      7,
      `a.${'b'.repeat(59)}`,
    ]) {
      expect(outcome(parseDocumentType(value))).toBe(
        `${DOCUMENT_ERRORS.FIELD_INVALID} documentType invalid`,
      );
    }
  });

  it('a calendar date', () => {
    expect(outcome(parseDocumentDate('2026-02-28'))).toBe('2026-02-28');
    for (const value of [
      '2026-13-01',
      '2026-00-10',
      '2026-01-32',
      '15/03/2026',
      '2026-3-5',
      null,
    ]) {
      expect(outcome(parseDocumentDate(value))).toBe(
        `${DOCUMENT_ERRORS.FIELD_INVALID} date invalid`,
      );
    }
  });

  it('a reason to cancel, trimmed and not too long', () => {
    expect(outcome(parseCancelReason('  Brouillon abandonné '))).toBe(
      'Brouillon abandonné',
    );
    expect(outcome(parseCancelReason(' '))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} reason required`,
    );
    expect(outcome(parseCancelReason('x'.repeat(201)))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} reason too_long`,
    );
    expect(outcome(parseCancelReason('x'.repeat(200)))).toBe('x'.repeat(200));
  });
});

describe('device numbers', () => {
  it('give devices codes D01 onwards, after the highest', () => {
    expect(deviceCodeOf(1)).toBe('D01');
    expect(deviceCodeOf(100)).toBe('D100');
    expect(nextDeviceNumber([])).toBe(1);
    expect(nextDeviceNumber(['D01', 'D07', 'D03'])).toBe(8);
    expect(nextDeviceNumber(['DX', 'D02'])).toBe(3);
  });

  it('print as the type, the device and six digits; a receipt as POS', () => {
    expect(provisionalNumber('sales.receipt', 'D07', 123)).toBe(
      'POS-D07-000123',
    );
    expect(provisionalNumber('sales.invoice', 'D07', 1)).toBe('INV-D07-000001');
    expect(provisionalNumber('sales.receipt', 'D07', 1234567)).toBe(
      'POS-D07-1234567',
    );
  });

  it('need a device key and a lease of 1 to 1000', () => {
    expect(outcome(parseDeviceKey(' till-1 '))).toBe('till-1');
    expect(outcome(parseDeviceKey('x'.repeat(101)))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} deviceKey required`,
    );
    expect(outcome(parseLeaseSize(1000))).toBe(1000);
    expect(outcome(parseLeaseSize(1))).toBe(1);
    for (const size of [0, 1001, 1.5, '5']) {
      expect(outcome(parseLeaseSize(size))).toBe(
        `${DOCUMENT_ERRORS.FIELD_INVALID} size invalid`,
      );
    }
  });
});
