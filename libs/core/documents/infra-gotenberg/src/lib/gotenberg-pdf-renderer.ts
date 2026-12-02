import type { PdfRenderer } from '@hk/core/documents/application';
import { pdfFailure, type PaperSize } from '@hk/core/documents/domain';

/**
 * PDFs from Gotenberg (ADR 0043): Chromium behind an HTTP API, in its own
 * container, run locked down (GOTENBERG_COMMAND in @hk/platform/testing,
 * and deploy/compose): no JavaScript, no address outside the page, no
 * downloads, no webhooks.
 *
 * - A4 takes the page's own CSS size.
 * - A receipt is one page of the roll's width, as long as the receipt:
 *   Chromium does not take "80mm auto" from CSS, so the width is sent here.
 * - A slow or unreachable Gotenberg answers DOCUMENTS_PDF_UNAVAILABLE
 *   (retry later); a refusal, or an answer that is not a PDF, answers
 *   DOCUMENTS_PDF_FAILED. Making a PDF changes nothing, so retrying is
 *   always safe.
 * - Nothing is logged: the page holds a customer's details.
 */

export interface GotenbergOptions {
  /** Where Gotenberg listens: "http://gotenberg:3000". */
  url: string;
  /** How long a PDF may take. Default 20 seconds. */
  timeoutMs?: number;
  /** The largest PDF accepted. Default 20 MB. */
  maxBytes?: number;
  /** When Gotenberg runs with --api-enable-basic-auth. */
  credentials?: { username: string; password: string };
  /** For tests. Default: the global fetch. */
  fetch?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

/** The roll's width for each receipt paper. */
const RECEIPT_WIDTH: Record<Exclude<PaperSize, 'a4'>, string> = {
  '80mm': '80mm',
  '58mm': '58mm',
};

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

/** Reads a body, refusing it as soon as it grows past the limit. */
const readCapped = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

export const createGotenbergPdfRenderer = (
  options: GotenbergOptions,
): PdfRenderer => {
  const endpoint = `${options.url.replace(/\/+$/, '')}/forms/chromium/convert/html`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const send = options.fetch ?? fetch;
  const authorization = options.credentials
    ? `Basic ${Buffer.from(`${options.credentials.username}:${options.credentials.password}`, 'utf8').toString('base64')}`
    : null;

  return {
    htmlToPdf: async (html, paper) => {
      const form = new FormData();
      form.append(
        'files',
        new Blob([html], { type: 'text/html; charset=utf-8' }),
        'index.html',
      );
      form.append('printBackground', 'true');
      if (paper === 'a4') {
        form.append('preferCssPageSize', 'true');
      } else {
        form.append('paperWidth', RECEIPT_WIDTH[paper]);
        form.append('singlePage', 'true');
        // The page's own @page margin applies.
        for (const side of [
          'marginTop',
          'marginBottom',
          'marginLeft',
          'marginRight',
        ]) {
          form.append(side, '0');
        }
      }

      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        let response: Response;
        try {
          response = await send(endpoint, {
            method: 'POST',
            body: form,
            signal: abort.signal,
            headers: authorization ? { authorization } : undefined,
          });
        } catch {
          // Unreachable, or too slow: it may work later.
          throw pdfFailure('later');
        }
        if (!response.ok) {
          // Overloaded or down: later. Anything else: the page was refused.
          throw pdfFailure(
            response.status === 429 || response.status >= 500
              ? 'later'
              : 'never',
          );
        }
        let body: Uint8Array | null;
        try {
          body = await readCapped(response, maxBytes);
        } catch {
          throw pdfFailure('later');
        }
        if (
          body === null ||
          !PDF_MAGIC.every((byte, index) => body?.[index] === byte)
        ) {
          throw pdfFailure('never');
        }
        return body;
      } finally {
        clearTimeout(timer);
      }
    },
  };
};
