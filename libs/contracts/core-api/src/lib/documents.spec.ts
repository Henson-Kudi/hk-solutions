import {
  CORE_DOCUMENTS_ROUTES,
  DOCUMENTS_PREFIX,
  documentType,
  setSeriesRequest,
  setStyleRequest,
  stylePreviewQuery,
} from './documents';
import { CORE_PUBLIC_ROUTES } from './gateway';

const ID = '018f2c1e-7a3b-7c4d-8e5f-60718293a4b5';

const STYLE = {
  accentColour: '#0f766e',
  logoFileId: ID,
  stampFileId: null,
  footer: null,
  paymentInstructions: null,
  receiptPaper: '80mm',
};

describe('the documents routes', () => {
  it('all sit under /documents, which the gateway forwards as a business route', () => {
    for (const path of Object.values(CORE_DOCUMENTS_ROUTES)) {
      expect(path.startsWith(`${DOCUMENTS_PREFIX}/`)).toBe(true);
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: DOCUMENTS_PREFIX,
      kind: 'business',
    });
  });

  it('are each declared once', () => {
    const paths = Object.values(CORE_DOCUMENTS_ROUTES);
    expect(new Set(paths).size).toBe(paths.length);
  });
});

describe('a series', () => {
  it('names a document type as lower-case words joined by dots', () => {
    expect(documentType.safeParse('sales.invoice').success).toBe(true);
    expect(documentType.safeParse('pos.cash_ticket').success).toBe(true);
    for (const bad of ['invoice', 'Sales.Invoice', 'sales.', '.invoice']) {
      expect(documentType.safeParse(bad).success).toBe(false);
    }
  });

  it('is set business-wide or for a branch, with the version seen once there is one', () => {
    expect(
      setSeriesRequest.safeParse({
        branchId: null,
        format: 'INV-{######}',
        resets: 'never',
      }).success,
    ).toBe(true);
    expect(
      setSeriesRequest.safeParse({
        branchId: ID,
        format: 'REC-{BR}-{YYYY}-{#####}',
        resets: 'yearly',
        version: 2,
      }).success,
    ).toBe(true);
    for (const bad of [
      { format: 'INV-{######}', resets: 'never' },
      { branchId: 'main', format: 'INV-{######}', resets: 'never' },
      { branchId: null, format: '', resets: 'never' },
      { branchId: null, format: 'X'.repeat(41), resets: 'never' },
      { branchId: null, format: 'INV-{######}', resets: 'monthly' },
      { branchId: null, format: 'INV-{######}', resets: 'never', version: 0 },
      { branchId: null, format: 'INV-{######}', resets: 'never', extra: 1 },
    ]) {
      expect(setSeriesRequest.safeParse(bad).success).toBe(false);
    }
  });
});

describe('a style', () => {
  it('is sent whole, with the version seen: 0 for the default', () => {
    expect(
      setStyleRequest.safeParse({ version: 0, style: STYLE }).success,
    ).toBe(true);
    for (const style of [
      { ...STYLE, accentColour: 'teal' },
      { ...STYLE, stampFileId: 'not-an-id' },
      { ...STYLE, accentColour: '#0f766' },
      { ...STYLE, logoFileId: 'logo.png' },
      { ...STYLE, footer: 'x'.repeat(501) },
      { ...STYLE, receiptPaper: 'a4' },
      { ...STYLE, colour: '#000000' },
      { accentColour: '#000000' },
    ]) {
      expect(setStyleRequest.safeParse({ version: 1, style }).success).toBe(
        false,
      );
    }
    expect(
      setStyleRequest.safeParse({ version: -1, style: STYLE }).success,
    ).toBe(false);
  });

  it('is previewed as an HTML invoice in English unless asked otherwise', () => {
    expect(stylePreviewQuery.parse({ type: 'invoice' })).toEqual({
      type: 'invoice',
      format: 'html',
      locale: 'en',
    });
    expect(
      stylePreviewQuery.parse({ type: 'receipt', format: 'pdf', locale: 'fr' }),
    ).toEqual({ type: 'receipt', format: 'pdf', locale: 'fr' });
    for (const bad of [
      {},
      { type: 'quote' },
      { type: 'invoice', format: 'docx' },
      { type: 'invoice', locale: 'de' },
    ]) {
      expect(stylePreviewQuery.safeParse(bad).success).toBe(false);
    }
  });
});
