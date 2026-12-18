import {
  DomainError,
  err,
  ok,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import { DOCUMENT_ERRORS } from './errors';

/**
 * What a document shows, and how a business wants it to look (ADR 0041).
 *
 * A product fills a DocumentContent from its own records; documents lays
 * it out. Amounts are decimal strings in the currency's minor units.
 */

export const PAPER_SIZES = ['a4', '80mm', '58mm'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];

export const RECEIPT_PAPERS = ['80mm', '58mm'] as const;
export type ReceiptPaper = (typeof RECEIPT_PAPERS)[number];

/**
 * SAMPLE is a page made up to show a business how its documents look
 * (ADR 0111): it is stamped, and is never a document of anyone's.
 */
export type DocumentStatus = 'DRAFT' | 'ISSUED' | 'VOIDED' | 'SAMPLE';

export interface SellerBlock {
  name: string;
  /** Address, phone, email: one line each, in order. */
  lines: readonly string[];
  /** The business's registration values by field key: { niu: "M0123…" }. */
  registration: Readonly<Record<string, string>>;
}

export interface BuyerBlock {
  name: string;
  lines: readonly string[];
  /** The customer's tax numbers by key: { niu: "P0456…" }. */
  taxIds: Readonly<Record<string, string>>;
}

export interface DocumentLine {
  description: string;
  quantity: string;
  /** "kg", "pcs"; null when the item has no unit to show. */
  unit: string | null;
  unitPrice: string;
  /** The discount on the line, as an amount; null when none. */
  discount: string | null;
  /** The tax rate as a fraction, "0.1925"; null when the line has no tax. */
  taxRate: string | null;
  /** True when the line's tax is exempt: the pack's wording is printed. */
  exempt: boolean;
  /** The line's amount excluding tax. */
  amount: string;
}

export interface TaxSummaryLine {
  /** "TVA 19,25 %", as the tax engine names it. */
  label: string;
  base: string;
  amount: string;
}

export interface DocumentTotals {
  net: string;
  tax: string;
  gross: string;
  /** Shown when part was paid. */
  paid: string | null;
  balance: string | null;
}

export interface DocumentContent {
  /** "sales.invoice". */
  documentType: string;
  status: DocumentStatus;
  /** The legal number, null until the server gives it. */
  number: string | null;
  /** The number a device gave offline, kept for good. */
  provisionalNumber: string | null;
  /** "YYYY-MM-DD". */
  issuedOn: string;
  dueOn: string | null;
  /** Printed only when it differs from the issue date. */
  suppliedOn: string | null;
  currency: string;
  minorUnits: number;
  seller: SellerBlock;
  /** Null for a walk-in sale. */
  buyer: BuyerBlock | null;
  lines: readonly DocumentLine[];
  taxes: readonly TaxSummaryLine[];
  totals: DocumentTotals;
  notes: string | null;
}

/** A registration field the law prints, with its label: "NIU". */
export interface PrintField {
  key: string;
  label: LocalizedText;
}

/**
 * What the law makes a document type show, from the country pack's
 * documents rules, with each field's label.
 */
export interface PrintRule {
  documentType: string;
  appliesWhen: { field: string; equals: string } | null;
  title: LocalizedText;
  sellerFields: readonly PrintField[];
  buyerFields: readonly PrintField[];
  exemptWording: LocalizedText | null;
}

/**
 * The rule for a document type of a business, if the law covers the
 * business: a rule that applies when a registration field holds a value
 * covers only businesses whose field holds it.
 */
export const printRuleFor = (
  rules: readonly PrintRule[],
  documentType: string,
  registration: Readonly<Record<string, string>>,
): PrintRule | null =>
  rules.find(
    (rule) =>
      rule.documentType === documentType &&
      (rule.appliesWhen === null ||
        registration[rule.appliesWhen.field] === rule.appliesWhen.equals),
  ) ?? null;

/** How a business wants its documents to look. */
export interface DocumentStyle {
  /** "#1F6FEB": headings, rules and the total. */
  accentColour: string;
  /** The logo, a stored image (core/files); null for none. */
  logoFileId: string | null;
  /**
   * The company stamp, a stored image (core/files) like the logo; null for
   * none. Printed at the end of a full-page document, never on a till
   * receipt (ADR 0117).
   */
  stampFileId: string | null;
  /** Printed at the foot of every document. */
  footer: string | null;
  /** Printed on invoices and quotes: bank, mobile money number. */
  paymentInstructions: string | null;
  /** The till's paper. */
  receiptPaper: ReceiptPaper;
  version: number;
}

export const STYLE_RULES = {
  footerMaxLength: 500,
  paymentInstructionsMaxLength: 500,
} as const;

/** A business that never set its style. */
export const DEFAULT_STYLE: DocumentStyle = {
  accentColour: '#1F2937',
  logoFileId: null,
  stampFileId: null,
  footer: null,
  paymentInstructions: null,
  receiptPaper: '80mm',
  version: 0,
};

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(DOCUMENT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    kind: 'validation',
    details: { field, reason },
  });

const optionalText = (
  value: unknown,
  field: string,
  max: number,
): Result<string | null> => {
  if (value === null || value === undefined) return ok(null);
  if (typeof value !== 'string') return err(invalid(field, 'invalid'));
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text === '') return ok(null);
  if (text.length > max) return err(invalid(field, 'too_long'));
  return ok(text);
};

/** Null, or the id of a stored file. */
const isFileId = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === 'string' && value !== '' && value.length <= 64);

export type StyleInput = Partial<
  Record<Exclude<keyof DocumentStyle, 'version'>, unknown>
>;

/** A style as a person set it: a colour as #RRGGBB in capitals, texts trimmed. */
export const parseDocumentStyle = (
  input: StyleInput,
): Result<Omit<DocumentStyle, 'version'>> => {
  const colour =
    typeof input.accentColour === 'string'
      ? input.accentColour.trim().toUpperCase()
      : '';
  if (!/^#[0-9A-F]{6}$/.test(colour)) {
    return err(invalid('accentColour', 'invalid'));
  }
  const logo = input.logoFileId ?? null;
  if (!isFileId(logo)) return err(invalid('logoFileId', 'invalid'));
  const stamp = input.stampFileId ?? null;
  if (!isFileId(stamp)) return err(invalid('stampFileId', 'invalid'));
  const footer = optionalText(
    input.footer,
    'footer',
    STYLE_RULES.footerMaxLength,
  );
  if (!footer.ok) return footer;
  const payment = optionalText(
    input.paymentInstructions,
    'paymentInstructions',
    STYLE_RULES.paymentInstructionsMaxLength,
  );
  if (!payment.ok) return payment;
  if (!(RECEIPT_PAPERS as readonly unknown[]).includes(input.receiptPaper)) {
    return err(invalid('receiptPaper', 'invalid'));
  }
  return ok({
    accentColour: colour,
    logoFileId: logo,
    stampFileId: stamp,
    footer: footer.value,
    paymentInstructions: payment.value,
    receiptPaper: input.receiptPaper as ReceiptPaper,
  });
};
