import {
  createFakeEmailSender,
  createFakeWhatsAppSender,
  createMessenger,
} from '@hk/core/comms/application';
import {
  DOCUMENT_ERRORS,
  type DocumentContent,
} from '@hk/core/documents/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import { sendRepositoryConformance } from './conformance';
import {
  createFakeDocumentSource,
  createFakeDocumentsGate,
  createFixedClock,
  createFixedLayoutProfiles,
  createInMemoryDocumentsStore,
  createRecordingDocumentsAudit,
  createTestShareTokens,
} from './in-memory';
import { createLayouts } from './layouts';
import { SENDING_USE_CASES, createSending } from './sending';
import { createSharing } from './sharing';
import type { BusinessScope } from './ports';

/**
 * Sending documents to customers (ADR 0044). Cases from BizTrack's receipt
 * sending, adapted: a link and never a file, a missing address refused and
 * not skipped, a timeout kept as unknown, the address stored masked. Every
 * name, number and address here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const CASHIER = id(0xa1);
const INVOICE = id(0xd001);
const PHONE = '+237677000001';
const EMAIL = 'client@example.com';

const content = (
  overrides: Partial<DocumentContent> = {},
): DocumentContent => ({
  documentType: 'sales.invoice',
  status: 'ISSUED',
  number: 'INV-000001',
  provisionalNumber: null,
  issuedOn: '2026-03-15',
  dueOn: null,
  suppliedOn: null,
  currency: 'XAF',
  minorUnits: 0,
  seller: { name: 'Boutique Test', lines: [], registration: {} },
  buyer: null,
  lines: [],
  taxes: [],
  totals: { net: '0', tax: '0', gross: '0', paid: null, balance: null },
  notes: null,
  ...overrides,
});

const world = () => {
  const store = createInMemoryDocumentsStore();
  const source = createFakeDocumentSource();
  const tokens = createTestShareTokens();
  const clock = createFixedClock();
  const audit = createRecordingDocumentsAudit();
  const email = createFakeEmailSender();
  const whatsapp = createFakeWhatsAppSender();
  const newId = sequentialIds(0x9);
  const sharing = createSharing({
    ...store,
    tokens,
    source,
    layouts: createLayouts({
      ...store,
      profiles: createFixedLayoutProfiles(),
      gate: createFakeDocumentsGate(),
    }),
    clock,
    newId,
    publicBaseUrl: 'https://app.example',
  });
  const sending = createSending({
    ...store,
    sharing,
    source,
    messenger: createMessenger({ email, whatsapp }),
    clock,
    newId,
    audit,
  });
  source.set('sales.invoice', INVOICE, {
    content: content(),
    locale: 'fr',
    logoSrc: null,
  });
  const request = (n: number) => ({
    scope: SHOP,
    actorUserId: CASHIER,
    requestId: `request-${n}`,
    documentType: 'sales.invoice',
    documentId: INVOICE,
  });
  const links = () =>
    sharing.listShares({
      scope: SHOP,
      documentType: 'sales.invoice',
      documentId: INVOICE,
    });
  return {
    store,
    source,
    tokens,
    clock,
    audit,
    email,
    whatsapp,
    sharing,
    sending,
    request,
    links,
  };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['field'], error.details?.['reason']]
          .filter(Boolean)
          .join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of sendRepositoryConformance) {
    it(testCase.name, () => testCase.run(createInMemoryDocumentsStore()));
  }
});

describe('the sending use cases', () => {
  it('all need the server', () => {
    expect(
      Object.values(SENDING_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('sending from the merchant’s own app', () => {
  it('gives a WhatsApp link to the customer with the message and a new link filled in', async () => {
    const made = world();
    const prepared = await made.sending.prepareSend({
      ...made.request(1),
      channel: 'own_whatsapp',
      to: PHONE,
    });
    const url = `https://app.example/d/${made.tokens.issued[0]}`;
    expect(prepared.url).toBe(url);
    expect(prepared.text).toBe(
      `Boutique Test : voici votre Facture INV-000001.\n${url}`,
    );
    expect(prepared.appLink).toBe(
      `https://wa.me/237677000001?text=${encodeURIComponent(prepared.text)}`,
    );
    expect(prepared.send).toMatchObject({
      channel: 'own_whatsapp',
      status: 'PREPARED',
      to: '+237•••••001',
      settledAt: '2026-03-15T09:00:00.000Z',
    });
    expect(made.whatsapp.sent).toEqual([]);
  });

  it('lets the merchant pick the customer in the app when no address is given', async () => {
    const made = world();
    const byWhatsApp = await made.sending.prepareSend({
      ...made.request(1),
      channel: 'own_whatsapp',
    });
    expect(byWhatsApp.appLink.startsWith('https://wa.me/?text=')).toBe(true);
    expect(byWhatsApp.send.to).toBeNull();
    const byEmail = await made.sending.prepareSend({
      ...made.request(2),
      channel: 'own_email',
      to: '',
    });
    expect(byEmail.appLink.startsWith('mailto:?subject=')).toBe(true);
    expect(byEmail.subject).toBe('Facture INV-000001 de Boutique Test');
  });

  it('opens the mail app to the customer’s address', async () => {
    const made = world();
    const prepared = await made.sending.prepareSend({
      ...made.request(1),
      channel: 'own_email',
      to: EMAIL,
    });
    expect(
      prepared.appLink.startsWith('mailto:client%40example.com?subject='),
    ).toBe(true);
    expect(prepared.send.to).toBe('c•••@example.com');
  });

  it('refuses a request id used before: the link is shown once', async () => {
    const made = world();
    await made.sending.prepareSend({
      ...made.request(1),
      channel: 'own_whatsapp',
      to: PHONE,
    });
    expect(
      await errorOf(() =>
        made.sending.prepareSend({
          ...made.request(1),
          channel: 'own_whatsapp',
          to: PHONE,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.SEND_MISMATCH);
    expect(await made.links()).toHaveLength(1);
  });
});

describe('sending through HK', () => {
  it('sends the WhatsApp template in the customer’s language, and records it accepted', async () => {
    const made = world();
    const send = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    const url = `https://app.example/d/${made.tokens.issued[0]}`;
    expect(made.whatsapp.sent).toEqual([
      {
        channel: 'whatsapp',
        to: PHONE,
        template: 'document_share',
        language: 'fr',
        parameters: ['Boutique Test', 'Facture INV-000001', url],
        sensitive: true,
      },
    ]);
    expect(send).toMatchObject({
      channel: 'whatsapp',
      to: '+237•••••001',
      status: 'ACCEPTED',
      errorCode: null,
      createdBy: CASHIER,
      settledAt: '2026-03-15T09:00:00.000Z',
    });
    expect(send.providerMessageId).not.toBeNull();
    expect(
      await made.sending.listSends({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: INVOICE,
      }),
    ).toEqual([send]);
  });

  it('sends an email with the link, marked never to be stored', async () => {
    const made = world();
    made.source.set('sales.invoice', INVOICE, {
      content: content(),
      locale: 'en',
      logoSrc: null,
    });
    await made.sending.sendDocument({
      ...made.request(1),
      channel: 'email',
      to: ` ${EMAIL} `,
    });
    expect(made.email.sent).toEqual([
      {
        channel: 'email',
        to: EMAIL,
        subject: 'Invoice INV-000001 from Boutique Test',
        text: `Boutique Test: here is your Invoice INV-000001.\nhttps://app.example/d/${made.tokens.issued[0]}`,
        sensitive: true,
      },
    ]);
  });

  it('names a document by its provisional number when it has no legal one yet', async () => {
    const made = world();
    made.source.set('sales.invoice', INVOICE, {
      content: content({ number: null, provisionalNumber: 'INV-D01-000007' }),
      locale: 'en',
      logoSrc: null,
    });
    await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    expect(made.whatsapp.last()?.parameters[1]).toBe('Invoice INV-D01-000007');
  });

  it('refuses a missing or malformed address, and sends nothing', async () => {
    const made = world();
    for (const [channel, to] of [
      ['whatsapp', ''],
      ['whatsapp', '677000001'],
      ['whatsapp', null],
      ['email', 'not-an-address'],
      ['email', PHONE],
    ] as const) {
      expect([
        to,
        await errorOf(() =>
          made.sending.sendDocument({ ...made.request(1), channel, to }),
        ),
      ]).toEqual([to, `${DOCUMENT_ERRORS.FIELD_INVALID} to invalid`]);
    }
    expect(made.whatsapp.sent).toEqual([]);
    expect(await made.links()).toEqual([]);
  });

  it('refuses a draft, a document that does not exist, and a request with no id', async () => {
    const made = world();
    made.source.set('sales.invoice', INVOICE, {
      content: content({ status: 'DRAFT' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(
      await errorOf(() =>
        made.sending.sendDocument({
          ...made.request(1),
          channel: 'whatsapp',
          to: PHONE,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.NOT_SHAREABLE);
    expect(
      await errorOf(() =>
        made.sending.sendDocument({
          ...made.request(2),
          documentId: id(0xd009),
          channel: 'whatsapp',
          to: PHONE,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.DOCUMENT_NOT_FOUND);
    expect(
      await errorOf(() =>
        made.sending.sendDocument({
          ...made.request(3),
          requestId: '',
          channel: 'whatsapp',
          to: PHONE,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} requestId required`);
    expect(made.whatsapp.sent).toEqual([]);
  });

  it('sends once for a request asked twice, and gives the same sending back', async () => {
    const made = world();
    const first = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    expect(
      await made.sending.sendDocument({
        ...made.request(1),
        channel: 'whatsapp',
        to: PHONE,
      }),
    ).toEqual(first);
    expect(made.whatsapp.sent).toHaveLength(1);
    expect(await made.links()).toHaveLength(1);
  });

  it('refuses a request id reused for another address, channel or document', async () => {
    const made = world();
    await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    for (const change of [
      { to: '+237677000002' },
      { channel: 'email' as const, to: EMAIL },
      { documentId: id(0xd002) },
    ]) {
      expect(
        await errorOf(() =>
          made.sending.sendDocument({
            ...made.request(1),
            channel: 'whatsapp',
            to: PHONE,
            ...change,
          }),
        ),
      ).toBe(DOCUMENT_ERRORS.SEND_MISMATCH);
    }
    expect(made.whatsapp.sent).toHaveLength(1);
  });
});

describe('a request id across channels', () => {
  it('is not taken as sent through HK when it was only prepared for the merchant’s own app', async () => {
    const made = world();
    await made.sending.prepareSend({
      ...made.request(1),
      channel: 'own_whatsapp',
      to: PHONE,
    });
    expect(
      await errorOf(() =>
        made.sending.sendDocument({
          ...made.request(1),
          channel: 'whatsapp',
          to: PHONE,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.SEND_MISMATCH);
    expect(made.whatsapp.sent).toEqual([]);
  });
});

describe('when the provider does not take the message', () => {
  it('records a refusal as failed, and closes the link that never went out', async () => {
    const made = world();
    made.whatsapp.failNext('rejected');
    const send = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    expect(send).toMatchObject({
      status: 'FAILED',
      errorCode: 'COMMS_PROVIDER_REJECTED',
      providerMessageId: null,
    });
    expect((await made.links()).map((link) => link.revokedAt !== null)).toEqual(
      [true],
    );
    expect(
      (
        await made.sending.listSends({
          scope: SHOP,
          documentType: 'sales.invoice',
          documentId: INVOICE,
        })
      )[0]?.status,
    ).toBe('FAILED');
  });

  it('records an unreachable provider as failed too: nothing was sent', async () => {
    const made = world();
    made.email.failNext('unavailable');
    const send = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'email',
      to: EMAIL,
    });
    expect(send).toMatchObject({
      status: 'FAILED',
      errorCode: 'COMMS_PROVIDER_UNAVAILABLE',
    });
  });

  it('records a timeout as unknown, keeps the link open, and never sends it again', async () => {
    const made = world();
    made.whatsapp.failNext('timeout');
    const send = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    expect(send).toMatchObject({
      status: 'UNKNOWN',
      errorCode: 'COMMS_DELIVERY_UNKNOWN',
    });
    // It may have reached the customer: the link must still open.
    expect((await made.links()).map((link) => link.revokedAt)).toEqual([null]);
    expect(
      await made.sending.sendDocument({
        ...made.request(1),
        channel: 'whatsapp',
        to: PHONE,
      }),
    ).toEqual(send);
    expect(made.whatsapp.sent).toEqual([]);
  });

  it('answers unknown for a sending left pending by a crash, without sending again', async () => {
    const made = world();
    const first = await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    // As if the server stopped between the provider call and saving its answer.
    await made.store.unitOfWork.tenant(SHOP, () =>
      made.store.sends.settleSend({
        ...first,
        status: 'PENDING',
        providerMessageId: null,
        settledAt: null,
      }),
    );
    expect(
      await made.sending.sendDocument({
        ...made.request(1),
        channel: 'whatsapp',
        to: PHONE,
      }),
    ).toMatchObject({
      status: 'UNKNOWN',
    });
    expect(made.whatsapp.sent).toHaveLength(1);
  });

  it('says so when no provider is set up for the channel', async () => {
    const store = createInMemoryDocumentsStore();
    const source = createFakeDocumentSource();
    const clock = createFixedClock();
    const newId = sequentialIds(0x9);
    const sharing = createSharing({
      ...store,
      tokens: createTestShareTokens(),
      source,
      layouts: createLayouts({
        ...store,
        profiles: createFixedLayoutProfiles(),
        gate: createFakeDocumentsGate(),
      }),
      clock,
      newId,
      publicBaseUrl: 'https://app.example',
    });
    const sending = createSending({
      ...store,
      sharing,
      source,
      messenger: createMessenger({}),
      clock,
      newId,
    });
    source.set('sales.invoice', INVOICE, {
      content: content(),
      locale: 'fr',
      logoSrc: null,
    });
    expect(
      await sending.sendDocument({
        scope: SHOP,
        actorUserId: null,
        requestId: 'r1',
        documentType: 'sales.invoice',
        documentId: INVOICE,
        channel: 'whatsapp',
        to: PHONE,
      }),
    ).toMatchObject({
      status: 'FAILED',
      errorCode: 'COMMS_CHANNEL_UNAVAILABLE',
    });
  });
});

describe('what is kept about a sending', () => {
  it('is the channel and a masked address: never the address, the link or the message', async () => {
    const made = world();
    await made.sending.sendDocument({
      ...made.request(1),
      channel: 'whatsapp',
      to: PHONE,
    });
    await made.sending.prepareSend({
      ...made.request(2),
      channel: 'own_email',
      to: EMAIL,
    });
    const kept = JSON.stringify([
      await made.sending.listSends({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: INVOICE,
      }),
      made.audit.events,
    ]);
    for (const secret of [PHONE, EMAIL, 'hkd_', 'voici votre'])
      expect([secret, kept.includes(secret)]).toEqual([secret, false]);
    expect(
      made.audit.events.map((event) => [
        event.entityType,
        event.details['channel'],
      ]),
    ).toEqual([
      ['core.document_send', 'whatsapp'],
      ['core.document_send', 'own_email'],
    ]);
  });
});
