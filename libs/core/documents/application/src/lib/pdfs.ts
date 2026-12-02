import type { LayoutService, RenderInput } from './layouts';
import type { PdfRenderer } from './ports';
import type { SharingService } from './sharing';

/**
 * Documents as PDFs, on the server (ADR 0043).
 *
 * The PDF is made from the very page a till prints and a phone saves
 * (ADR 0041), so it looks the same everywhere. It is made when asked and
 * not stored: nothing waits at a public address for ever, and a document
 * voided later is never served from an old copy.
 */
export const PDF_USE_CASES = {
  renderPdf: { name: 'core.documents.render_pdf', offline: false },
  // Public: whoever holds the link.
  openSharedPdf: { name: 'core.documents.open_shared_pdf', offline: false },
} as const;

export interface PdfOptions {
  layouts: LayoutService;
  sharing: SharingService;
  renderer: PdfRenderer;
}

export interface PdfService {
  /** A document a product or app may already show, as a PDF. */
  renderPdf(input: RenderInput): Promise<Uint8Array>;
  /** The document behind a link, as a PDF: the same answers as openShared. */
  openSharedPdf(input: { token: unknown }): Promise<Uint8Array>;
}

export const createPdfs = (options: PdfOptions): PdfService => {
  const { layouts, sharing, renderer } = options;
  return {
    // The page is rendered inside its unit of work; the PDF is made after
    // it, so no database transaction waits on the PDF service.
    renderPdf: async (input) => {
      const page = await layouts.renderPage(input);
      return renderer.htmlToPdf(page.html, page.paper);
    },
    openSharedPdf: async (input) => {
      const page = await sharing.openSharedPage(input);
      return renderer.htmlToPdf(page.html, page.paper);
    },
  };
};
