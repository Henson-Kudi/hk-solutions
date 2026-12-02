# ADR 0043: Documents as PDFs, through Gotenberg

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0041 (layouts), ADR 0042 (share links), plan row 3.9 (core/documents)

## Context

The fourth part of plan row 3.9. ADR 0041 settled one HTML page per document, printed on a till,
saved as a PDF on a phone or the desktop, and turned into a PDF on the server. This part is the
server's PDF.

BizTrack made PDFs with a headless browser inside its API and kept every one at a permanent public
address.

## Decision

### Gotenberg, in its own container

- **Gotenberg** (open source: Chromium behind an HTTP API, image pinned by digest, version 8.40.0)
  turns the page into a PDF.
- **No browser runs inside an HK service.** A crash, a memory spike or a hostile page stays in that
  container.
- **It runs locked down**, as in tests (`GOTENBERG_COMMAND` in `@hk/platform/testing`) and in
  `deploy/compose`:
  - JavaScript off;
  - every address outside the page refused, public and private, so a page cannot be used to reach
    HK's own network;
  - downloads, webhooks and LibreOffice off.

  Checked against the real container: it even refused Chromium's own update check.

- **When it asks for basic authentication**, the adapter signs in.
- **Running it in production** (network policy, sizing) is a deployment matter for later.

### The paper

Tried against the real Chromium:

- **A4 takes the page's own CSS size**, and comes out 595 × 842 points.
- **A receipt is sent with the roll's width and "one page"**, and comes out 80 mm or 58 mm wide and
  as long as the receipt.

`size: 80mm auto` is not valid CSS, so Chromium ignored it and printed US Letter. The receipt page of
ADR 0041 had it, and now sets no page size: its body is the roll's width, and each page says its
paper in `data-paper`. Layouts and sharing now return the paper with the page (`renderPage`,
`openSharedPage`), for whoever prints it.

### Failures say whether to retry

The same advice as core/comms:

| Answer                          | Error                       | `retry` |
| ------------------------------- | --------------------------- | ------- |
| Unreachable, 429, 5xx, too slow | `DOCUMENTS_PDF_UNAVAILABLE` | later   |
| Refused (4xx)                   | `DOCUMENTS_PDF_FAILED`      | never   |
| Not a PDF                       | `DOCUMENTS_PDF_FAILED`      | never   |
| Larger than allowed             | `DOCUMENTS_PDF_FAILED`      | never   |

- **Making a PDF changes nothing**, so a retry after a timeout is safe: there is no "unknown"
  outcome here.
- **Each request waits 20 seconds at most**, and a PDF is capped at 20 MB as it streams in.
- **Nothing is logged**, because the page holds a customer's details.

### Made when asked, never stored

- **`renderPdf`**, for a document a product or app may show.
- **`openSharedPdf`**, behind a share link, with the same answers as `openShared`.
- **No PDF is kept.** Nothing waits at a public address for ever, and a document voided after
  sharing is never served from an old copy.
- **The page is rendered inside its unit of work, and the PDF made after it**, so no database
  transaction waits on Gotenberg.

## Consequences

- **A new lib, `core/documents/infra-gotenberg`**, with `createGotenbergPdfRenderer`.
- **Local stack:** `pnpm infra:up` starts Gotenberg on 127.0.0.1:30100, used by tests through
  `HK_TEST_GOTENBERG_URL`.
- **CI:** CI starts the pinned container itself (`HK_TEST_CONTAINERS=1`). The image is about
  2.4 GB, so its first pull adds time to a run.
- **The PDF port now takes the paper:** `PdfRenderer.htmlToPdf(html, paper)`.
- **Sending by WhatsApp and email is the next part.**
