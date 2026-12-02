import {
  DEFAULT_STYLE,
  DOCUMENT_ERRORS,
  renderDocumentHtml,
  type DocumentContent,
  type PaperSize,
} from '@hk/core/documents/domain';
import {
  acquireGotenberg,
  gotenbergAvailable,
  type StartedGotenberg,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import { createGotenbergPdfRenderer } from './gotenberg-pdf-renderer';

/**
 * PDFs from Gotenberg (ADR 0043): first against a fake fetch, for every
 * way the service can fail; then against a real Gotenberg, locked down as
 * in production, for what comes out. Every name here is invented.
 */

const PDF = Uint8Array.from('%PDF-1.4 fake', (char) => char.charCodeAt(0));

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? `${error.code} ${String(error.details?.['retry'])}`
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

interface Sent {
  url: string;
  fields: Record<string, string>;
  page: string;
  headers: Record<string, string>;
}

/** A fetch that records what was sent and answers `answer`. */
const fakeFetch = (answer: () => Promise<Response>) => {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    const fields: Record<string, string> = {};
    let page = '';
    for (const [name, value] of form.entries()) {
      if (typeof value === 'string') fields[name] = value;
      else page = await value.text();
    }
    sent.push({
      url,
      fields,
      page,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
};

const ok = () => Promise.resolve(new Response(PDF, { status: 200 }));

describe('the request to Gotenberg', () => {
  it('sends the page and takes A4 from it', async () => {
    const fake = fakeFetch(ok);
    const renderer = createGotenbergPdfRenderer({
      url: 'http://gotenberg:3000/',
      fetch: fake.fetch,
    });
    expect(await renderer.htmlToPdf('<p>Facture</p>', 'a4')).toEqual(PDF);
    expect(fake.sent).toEqual([
      {
        url: 'http://gotenberg:3000/forms/chromium/convert/html',
        fields: { printBackground: 'true', preferCssPageSize: 'true' },
        page: '<p>Facture</p>',
        headers: {},
      },
    ]);
  });

  it('prints a receipt as one page of the roll’s width', async () => {
    const fake = fakeFetch(ok);
    const renderer = createGotenbergPdfRenderer({
      url: 'http://gotenberg:3000',
      fetch: fake.fetch,
    });
    for (const paper of ['80mm', '58mm'] as const)
      await renderer.htmlToPdf('<p>Reçu</p>', paper);
    expect(fake.sent.map((sent) => sent.fields)).toEqual(
      ['80mm', '58mm'].map((width) => ({
        printBackground: 'true',
        paperWidth: width,
        singlePage: 'true',
        marginTop: '0',
        marginBottom: '0',
        marginLeft: '0',
        marginRight: '0',
      })),
    );
  });

  it('signs in when Gotenberg asks for basic authentication', async () => {
    const fake = fakeFetch(ok);
    await createGotenbergPdfRenderer({
      url: 'http://gotenberg:3000',
      credentials: { username: 'hk', password: 'test-only-password' }, // gitleaks:allow (invented)
      fetch: fake.fetch,
    }).htmlToPdf('<p/>', 'a4');
    expect(fake.sent[0]?.headers).toEqual({
      authorization: `Basic ${Buffer.from('hk:test-only-password').toString('base64')}`, // gitleaks:allow (invented)
    });
  });
});

describe('when Gotenberg fails', () => {
  const failing = (
    answer: () => Promise<Response>,
    options: { timeoutMs?: number; maxBytes?: number } = {},
  ) =>
    createGotenbergPdfRenderer({
      url: 'http://gotenberg:3000',
      fetch: fakeFetch(answer).fetch,
      ...options,
    });

  it('says retry later when it is unreachable, overloaded or down', async () => {
    for (const answer of [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(new Response('busy', { status: 429 })),
      () => Promise.resolve(new Response('down', { status: 503 })),
      () => Promise.resolve(new Response('broken', { status: 500 })),
    ]) {
      expect(await errorOf(() => failing(answer).htmlToPdf('<p/>', 'a4'))).toBe(
        `${DOCUMENT_ERRORS.PDF_UNAVAILABLE} later`,
      );
    }
  });

  it('says retry later when it is too slow, and stops waiting', async () => {
    const slow = (async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
      })) as unknown as typeof globalThis.fetch;
    const renderer = createGotenbergPdfRenderer({
      url: 'http://gotenberg:3000',
      timeoutMs: 20,
      fetch: slow,
    });
    expect(await errorOf(() => renderer.htmlToPdf('<p/>', 'a4'))).toBe(
      `${DOCUMENT_ERRORS.PDF_UNAVAILABLE} later`,
    );
  });

  it('says retrying will not help when it refuses the page', async () => {
    for (const status of [400, 413]) {
      expect(
        await errorOf(() =>
          failing(() =>
            Promise.resolve(new Response('no', { status })),
          ).htmlToPdf('<p/>', 'a4'),
        ),
      ).toBe(`${DOCUMENT_ERRORS.PDF_FAILED} never`);
    }
  });

  it('refuses an answer that is not a PDF, or larger than allowed', async () => {
    expect(
      await errorOf(() =>
        failing(() =>
          Promise.resolve(new Response('<html>', { status: 200 })),
        ).htmlToPdf('<p/>', 'a4'),
      ),
    ).toBe(`${DOCUMENT_ERRORS.PDF_FAILED} never`);
    expect(
      await errorOf(() =>
        failing(ok, { maxBytes: PDF.byteLength - 1 }).htmlToPdf('<p/>', 'a4'),
      ),
    ).toBe(`${DOCUMENT_ERRORS.PDF_FAILED} never`);
    expect(
      await failing(ok, { maxBytes: PDF.byteLength }).htmlToPdf('<p/>', 'a4'),
    ).toEqual(PDF);
    const declaredTooLarge = () =>
      Promise.resolve(
        new Response(PDF, {
          status: 200,
          headers: { 'content-length': String(10 ** 9) },
        }),
      );
    expect(
      await errorOf(() => failing(declaredTooLarge).htmlToPdf('<p/>', 'a4')),
    ).toBe(`${DOCUMENT_ERRORS.PDF_FAILED} never`);
  });
});

const describeWithGotenberg = gotenbergAvailable() ? describe : describe.skip;

describe('test setup', () => {
  it('has a Gotenberg to test against when running in CI', () => {
    if (process.env['CI']) expect(gotenbergAvailable()).toBe(true);
  });
});

/** The page sizes of a PDF, in points, read from its MediaBox entries. */
const pageSizesOf = (pdf: Uint8Array): number[][] =>
  [
    ...Buffer.from(pdf)
      .toString('latin1')
      .matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g),
  ].map((match) => [
    Math.round(Number(match[1])),
    Math.round(Number(match[2])),
  ]);

const RECEIPT: DocumentContent = {
  documentType: 'sales.receipt',
  status: 'ISSUED',
  number: null,
  provisionalNumber: 'POS-D01-000001',
  issuedOn: '2026-03-15',
  dueOn: null,
  suppliedOn: null,
  currency: 'XAF',
  minorUnits: 0,
  seller: { name: 'Boutique Test', lines: ['Douala'], registration: {} },
  buyer: null,
  lines: [
    {
      description: 'Pain',
      quantity: '2',
      unit: null,
      unitPrice: '250',
      discount: null,
      taxRate: null,
      exempt: false,
      amount: '500',
    },
  ],
  taxes: [],
  totals: { net: '500', tax: '0', gross: '500', paid: null, balance: null },
  notes: null,
};

describeWithGotenberg('a real Gotenberg, locked down', () => {
  let gotenberg: StartedGotenberg | undefined;

  beforeAll(async () => {
    gotenberg = await acquireGotenberg();
  }, 600_000);

  afterAll(async () => {
    await gotenberg?.stop();
  });

  const pdfOf = (
    paper: PaperSize,
    content: DocumentContent = RECEIPT,
  ): Promise<Uint8Array> =>
    createGotenbergPdfRenderer({
      url: gotenberg?.url ?? '',
      timeoutMs: 60_000,
    }).htmlToPdf(
      renderDocumentHtml(content, {
        locale: 'fr',
        paper,
        style: DEFAULT_STYLE,
        rule: null,
        logoSrc: null,
      }),
      paper,
    );

  it('prints a document on A4', async () => {
    const pdf = await pdfOf('a4', {
      ...RECEIPT,
      documentType: 'sales.invoice',
    });
    expect(Buffer.from(pdf.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    expect(pageSizesOf(pdf)).toEqual([[595, 842]]);
  }, 120_000);

  it('prints a receipt as one page of the roll’s width, shorter than A4', async () => {
    // The roll's width in points (72 per inch), within the one point
    // Chromium rounds to: 80 mm is 226.8 pt, 58 mm is 164.4 pt.
    for (const [paper, millimetres] of [
      ['80mm', 80],
      ['58mm', 58],
    ] as const) {
      const sizes = pageSizesOf(await pdfOf(paper));
      expect([paper, sizes.length]).toEqual([paper, 1]);
      const [width = 0, height = 0] = sizes[0] ?? [];
      expect(Math.abs(width - (millimetres / 25.4) * 72)).toBeLessThanOrEqual(
        1,
      );
      expect(height).toBeLessThan(842);
    }
  }, 120_000);

  it('makes the PDF even when the page points outside, without going there', async () => {
    const html = renderDocumentHtml(RECEIPT, {
      locale: 'fr',
      paper: 'a4',
      style: DEFAULT_STYLE,
      rule: null,
      logoSrc: null,
    }).replace('</body>', '<img src="https://example.com/tracker.png"></body>');
    const pdf = await createGotenbergPdfRenderer({
      url: gotenberg?.url ?? '',
      timeoutMs: 60_000,
    }).htmlToPdf(html, 'a4');
    expect(pageSizesOf(pdf)).toEqual([[595, 842]]);
  }, 120_000);
});
