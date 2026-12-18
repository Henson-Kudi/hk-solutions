import { z } from 'zod';

/**
 * How the business's documents are numbered and how they look (ADR 0040,
 * ADR 0041, ADR 0111), under /documents, a prefix of the `business` kind.
 *
 * Reading needs `documents:view`, a change `documents:configure`: the
 * owner, and by default the manager and the accountant (the viewer may
 * read). A change carries the `version` the person saw: one made since is
 * not overwritten (409).
 *
 * Products number their documents themselves, through internal calls; no
 * route here gives a number. Sharing and sending a document come with the
 * products' documents.
 */
export const DOCUMENTS_PREFIX = '/documents';

export const CORE_DOCUMENTS_ROUTES = {
  /** GET: the series the business set, and the default of each document type. */
  series: '/documents/series',
  /**
   * PUT: the series of a document type, business-wide (branchId null) or
   * for a branch. Its format applies from the next number.
   */
  seriesOfType: '/documents/series/:documentType',
  /** GET: the business's style, or HK's default (version 0). PUT: all of it. */
  style: '/documents/style',
  /**
   * GET: a sample invoice or receipt in the business's style, stamped
   * SAMPLE: HTML, or a PDF (503 when the PDF service is not there or not
   * answering, so try again later).
   */
  stylePreview: '/documents/style/preview',
  /**
   * GET: the bytes of the style's logo (ADR 0112), with its type; 404 when
   * the style has none.
   */
  styleLogo: '/documents/style/logo',
  /**
   * GET: the bytes of the style's company stamp (ADR 0117), with its type;
   * 404 when the style has none.
   */
  styleStamp: '/documents/style/stamp',
} as const;

/** "sales.invoice": lower-case words joined by dots. */
export const documentType = z
  .string()
  .max(60)
  .regex(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/);

export const seriesResets = z.enum(['never', 'yearly']);

/**
 * `format` is literal capitals, digits and `_./-`, with the parts the
 * number is made from: {YYYY} or {YY} the year, {MM} the month, {BR} the
 * branch's code (a branch's series only), and {###…} the sequence, 3 to 10
 * digits: "INV-{YYYY}-{######}". A series that restarts each year shows
 * the year. `version` is the one the person saw; left out for a first
 * series.
 */
export const setSeriesRequest = z.strictObject({
  branchId: z.uuid().nullable(),
  format: z.string().min(1).max(40),
  resets: seriesResets,
  version: z.int().min(1).optional(),
});

export const seriesView = z.object({
  id: z.string(),
  documentType: z.string(),
  branchId: z.string().nullable(),
  format: z.string(),
  resets: seriesResets,
  version: z.int(),
});

export const seriesOverview = z.object({
  series: z.array(seriesView),
  /** What a document type is numbered with until the business sets a series. */
  defaults: z.array(
    z.object({
      documentType: z.string(),
      format: z.string(),
      resets: seriesResets,
    }),
  ),
});

export const receiptPaper = z.enum(['80mm', '58mm']);

/**
 * The whole style. `logoFileId` and `stampFileId` are stored images of the
 * business (POST /files), or null for none. The footer and payment instructions are at most
 * 500 characters, and an empty one is none.
 */
export const documentStyleFields = z.strictObject({
  accentColour: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  logoFileId: z.uuid().nullable(),
  stampFileId: z.uuid().nullable(),
  footer: z.string().max(500).nullable(),
  paymentInstructions: z.string().max(500).nullable(),
  receiptPaper,
});

/** `version` is the one the person saw: 0 for HK's default. */
export const setStyleRequest = z.strictObject({
  version: z.int().min(0),
  style: documentStyleFields,
});

export const documentStyleView = z.object({
  accentColour: z.string(),
  logoFileId: z.string().nullable(),
  stampFileId: z.string().nullable(),
  footer: z.string().nullable(),
  paymentInstructions: z.string().nullable(),
  receiptPaper,
  version: z.int(),
});

export const stylePreviewQuery = z.strictObject({
  type: z.enum(['invoice', 'receipt']),
  format: z.enum(['html', 'pdf']).default('html'),
  locale: z.enum(['en', 'fr']).default('en'),
  /**
   * The branch whose details fill the seller block; the business's when
   * left out. A detail the branch has not set is the business's (ADR 0117).
   */
  branchId: z.uuid().optional(),
});

export type SetSeriesRequest = z.infer<typeof setSeriesRequest>;
export type SeriesView = z.infer<typeof seriesView>;
export type SeriesOverview = z.infer<typeof seriesOverview>;
export type SetStyleRequest = z.infer<typeof setStyleRequest>;
export type DocumentStyleView = z.infer<typeof documentStyleView>;
export type StylePreviewQuery = z.infer<typeof stylePreviewQuery>;
