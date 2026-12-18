import {
  DEFAULT_STYLE,
  DOCUMENT_ERRORS,
  type DocumentContent,
  type DocumentSend,
  type DocumentStyle,
  type IssuedNumber,
  type Series,
  type ShareLink,
} from '@hk/core/documents/domain';
import { DomainError } from '@hk/platform/universal';
import {
  expectDomainError,
  expectEqual,
  sequentialIds,
  type ConformanceCase,
} from '@hk/platform/test-kit';
import {
  createFakeDocumentsGate,
  createFixedLayoutProfiles,
  createFixedNumberingProfiles,
} from './in-memory';
import { createLayouts } from './layouts';
import { createNumbering } from './numbering';
import type {
  Actor,
  BusinessScope,
  DocumentStyleRepository,
  DocumentsUnitOfWork,
  SendRepository,
  SharePointers,
  ShareRepository,
  NumberingRepository,
} from './ports';

/**
 * What every storage of numbering must do, including keeping businesses
 * apart. Each adapter's test file runs these against itself. Every case
 * starts with empty storage.
 *
 * Every id here is invented.
 */
export interface DocumentsStorageSubject {
  numbering: NumberingRepository;
  styles: DocumentStyleRepository;
  shares: ShareRepository;
  pointers: SharePointers;
  sends: SendRepository;
  unitOfWork: DocumentsUnitOfWork;
}

type DocumentsCase = ConformanceCase<DocumentsStorageSubject>;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const A: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const B: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const C: BusinessScope = { tenantId: id(0xf002), businessId: id(0xb003) };
const OWNER: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const BRANCH = id(0xbb01);

const series = (n: number, overrides: Partial<Series> = {}): Series => ({
  id: id(0x5000 + n),
  documentType: 'sales.invoice',
  branchId: null,
  format: 'INV-{######}',
  resets: 'never',
  version: 1,
  ...overrides,
});

const issued = (
  n: number,
  overrides: Partial<IssuedNumber> = {},
): IssuedNumber => ({
  documentType: 'sales.invoice',
  documentId: id(0xd000 + n),
  number: `INV-${String(n).padStart(6, '0')}`,
  seriesId: series(1).id,
  period: '',
  sequence: n,
  date: '2026-03-15',
  branchId: null,
  status: 'ASSIGNED',
  cancelReason: null,
  ...overrides,
});

const inA = <T>(subject: DocumentsStorageSubject, action: () => Promise<T>) =>
  subject.unitOfWork.tenant(A, action);

export const numberingRepositoryConformance: readonly DocumentsCase[] = [
  {
    name: 'stores series and reads them back by type then branch, one per type and branch',
    run: async (subject) => {
      const invoices = series(1);
      const branchInvoices = series(2, {
        branchId: BRANCH,
        format: 'INV-{BR}-{######}',
      });
      const receipts = series(3, {
        documentType: 'sales.receipt',
        format: 'REC-{YYYY}-{#####}',
        resets: 'yearly',
      });
      await inA(subject, async () => {
        for (const each of [receipts, branchInvoices, invoices])
          await subject.numbering.insertSeries(each);
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.numbering.listSeries(),
          [invoices, branchInvoices, receipts],
          'listed',
        );
        expectEqual(
          await subject.numbering.findSeries('sales.invoice', BRANCH),
          branchInvoices,
          'a branch’s',
        );
        expectEqual(
          await subject.numbering.findSeries('sales.invoice', null),
          invoices,
          'the business’s',
        );
        expectEqual(
          await subject.numbering.findSeries('sales.quote', null),
          null,
          'none',
        );
      });
      await expectDomainError(
        () => inA(subject, () => subject.numbering.insertSeries(series(4))),
        DOCUMENT_ERRORS.FIELD_INVALID,
      );
    },
  },
  {
    name: 'saves a series at its next version, and refuses a change made from an older one',
    run: async (subject) => {
      await inA(subject, () => subject.numbering.insertSeries(series(1)));
      expectEqual(
        await inA(subject, () =>
          subject.numbering.updateSeries({
            ...series(1),
            format: 'F-{######}',
          }),
        ),
        { ...series(1), format: 'F-{######}', version: 2 },
        'saved',
      );
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.numbering.updateSeries({
              ...series(1),
              format: 'LATE-{###}',
            }),
          ),
        DOCUMENT_ERRORS.CHANGED_MEANWHILE,
      );
    },
  },
  {
    name: 'counts each series and period from 1, apart, and gives back what a failed unit of work took',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.numbering.insertSeries(series(1));
        await subject.numbering.insertSeries(
          series(2, { documentType: 'sales.receipt' }),
        );
      });
      const next = (seriesId: string, period: string) =>
        inA(subject, () => subject.numbering.nextSequence(seriesId, period));
      expectEqual(await next(series(1).id, ''), 1, 'first');
      expectEqual(await next(series(1).id, ''), 2, 'second');
      expectEqual(await next(series(2).id, '2026'), 1, 'another series');
      expectEqual(await next(series(2).id, '2027'), 1, 'another year');
      await expectDomainError(
        () =>
          inA(subject, async () => {
            await subject.numbering.nextSequence(series(1).id, '');
            // The document's own work fails after its number was taken.
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(await next(series(1).id, ''), 3, 'given back, no gap');
    },
  },
  {
    name: 'keeps one number per document, one document per number within a type and one per step of a counter, and keeps a cancelled one',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.numbering.insertSeries(series(1));
        await subject.numbering.insertSeries(
          series(2, { documentType: 'sales.credit_note' }),
        );
        await subject.numbering.insertNumber(issued(1));
      });
      for (const clash of [
        issued(2, { number: 'INV-000001' }),
        issued(1, { number: 'INV-000099', sequence: 99 }),
        issued(2, { sequence: 1 }),
      ]) {
        await expectDomainError(
          () => inA(subject, () => subject.numbering.insertNumber(clash)),
          DOCUMENT_ERRORS.NUMBER_TAKEN,
        );
      }
      // Another type, from its own series, may use the same number text.
      await inA(subject, () =>
        subject.numbering.insertNumber(
          issued(1, {
            documentType: 'sales.credit_note',
            seriesId: series(2).id,
          }),
        ),
      );
      await inA(subject, () => subject.numbering.insertNumber(issued(2)));
      await inA(subject, () =>
        subject.numbering.updateNumber({
          ...issued(1),
          status: 'CANCELLED',
          cancelReason: 'Brouillon abandonné',
        }),
      );
      await inA(subject, async () => {
        expectEqual(
          await subject.numbering.findNumber(
            'sales.invoice',
            issued(1).documentId,
          ),
          {
            ...issued(1),
            status: 'CANCELLED',
            cancelReason: 'Brouillon abandonné',
          },
          'kept, cancelled',
        );
        expectEqual(
          await subject.numbering.findNumber(
            'sales.invoice',
            issued(2).documentId,
          ),
          issued(2),
          'the other untouched',
        );
        expectEqual(
          await subject.numbering.seriesUsed(series(1).id),
          true,
          'used',
        );
        expectEqual(
          await subject.numbering.seriesUsed(id(0x5999)),
          false,
          'unused',
        );
      });
    },
  },
  {
    name: 'gives each device its own code, and each device and type its own blocks, end to end',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.numbering.insertDevice({
          id: id(0xe1),
          deviceKey: 'till-1',
          code: 'D01',
        });
        await subject.numbering.insertDevice({
          id: id(0xe2),
          deviceKey: 'till-2',
          code: 'D02',
        });
      });
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.numbering.insertDevice({
              id: id(0xe3),
              deviceKey: 'till-3',
              code: 'D01',
            }),
          ),
        DOCUMENT_ERRORS.FIELD_INVALID,
      );
      const take = (device: string, type: string, size: number) =>
        inA(subject, () =>
          subject.numbering.takeDeviceBlock(device, type, size),
        );
      expectEqual(await take(id(0xe1), 'sales.receipt', 50), 1, 'first block');
      expectEqual(await take(id(0xe1), 'sales.receipt', 50), 51, 'next block');
      expectEqual(
        await take(id(0xe2), 'sales.receipt', 10),
        1,
        'another device',
      );
      expectEqual(await take(id(0xe1), 'sales.quote', 5), 1, 'another type');
      await inA(subject, async () => {
        await subject.numbering.insertLease({
          id: id(0x1e1),
          deviceId: id(0xe1),
          documentType: 'sales.receipt',
          from: 1,
          to: 50,
        });
        expectEqual(
          await subject.numbering.findLease(id(0x1e1)),
          {
            id: id(0x1e1),
            deviceId: id(0xe1),
            documentType: 'sales.receipt',
            from: 1,
            to: 50,
          },
          'lease',
        );
        expectEqual(
          await subject.numbering.findDevice('till-2'),
          { id: id(0xe2), deviceKey: 'till-2', code: 'D02' },
          'device',
        );
        expectEqual(
          (await subject.numbering.listDevices())
            .map((each) => each.code)
            .sort(),
          ['D01', 'D02'],
          'devices',
        );
      });
    },
  },
];

export const numberingRepositoryFailureConformance: readonly DocumentsCase[] = [
  {
    name: 'one business never sees or changes another’s series, numbers, devices or leases',
    run: async (subject) => {
      await inA(subject, async () => {
        await subject.numbering.insertSeries(series(1));
        await subject.numbering.insertNumber(issued(1));
        await subject.numbering.insertDevice({
          id: id(0xe1),
          deviceKey: 'till-1',
          code: 'D01',
        });
        await subject.numbering.insertLease({
          id: id(0x1e1),
          deviceId: id(0xe1),
          documentType: 'sales.receipt',
          from: 1,
          to: 5,
        });
      });
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.numbering.listSeries(), [], 'series');
          expectEqual(
            await subject.numbering.findNumber(
              'sales.invoice',
              issued(1).documentId,
            ),
            null,
            'number',
          );
          expectEqual(
            await subject.numbering.findDevice('till-1'),
            null,
            'device',
          );
          expectEqual(
            await subject.numbering.findLease(id(0x1e1)),
            null,
            'lease',
          );
          // Their own series and numbers may share everything but ids.
          await subject.numbering.insertSeries(
            series(1, { id: other === B ? id(0x5101) : id(0x5201) }),
          );
          await subject.numbering.insertNumber(
            issued(1, { seriesId: other === B ? id(0x5101) : id(0x5201) }),
          );
          await subject.numbering.insertDevice({
            id: other === B ? id(0xe11) : id(0xe21),
            deviceKey: 'till-1',
            code: 'D01',
          });
        });
      }
      await inA(subject, async () => {
        expectEqual(
          (await subject.numbering.listSeries()).length,
          1,
          'still one',
        );
        expectEqual(
          await subject.numbering.nextSequence(series(1).id, ''),
          1,
          'its own counter',
        );
      });
    },
  },
];

/**
 * What a till asks of numbering offline, after the server set it. Run on
 * every storage, it must give NUMBERING_PARITY_TRANSCRIPT.
 */
export const runNumberingParityScenario = async (
  subject: DocumentsStorageSubject,
): Promise<string[]> => {
  const service = createNumbering({
    ...subject,
    profiles: createFixedNumberingProfiles({ [BRANCH]: 'AKWA' }),
    gate: createFakeDocumentsGate(),
    newId: sequentialIds(0x9),
  });
  const on = { scope: A, actor: OWNER };
  await service.setSeries({
    ...on,
    documentType: 'sales.receipt',
    branchId: BRANCH,
    format: 'rec-{br}-{yy}-{#####}',
    resets: 'yearly',
  });
  await service.setSeries({
    ...on,
    documentType: 'sales.invoice',
    branchId: null,
    format: 'FAC-{#######}',
    resets: 'never',
  });
  const assigned = await service.assignNumber({
    scope: A,
    documentType: 'sales.receipt',
    documentId: id(0xd001),
    date: '2026-03-15',
    branchId: BRANCH,
  });
  return [
    ...(await service.listSeries(on)).map(
      (each) =>
        `series: ${each.documentType} | ${each.branchId === null ? 'business' : 'branch'} | ${each.format} | ${each.resets} | v${each.version}`,
    ),
    `assigned: ${assigned.number}`,
  ];
};

export const NUMBERING_PARITY_TRANSCRIPT: readonly string[] = [
  'series: sales.invoice | business | FAC-{#######} | never | v1',
  // Kept in capitals as typed.
  'series: sales.receipt | branch | REC-{BR}-{YY}-{#####} | yearly | v1',
  'assigned: REC-AKWA-26-00001',
];

const style = (overrides: Partial<DocumentStyle> = {}): DocumentStyle => ({
  accentColour: '#1F6FEB',
  logoFileId: id(0xf11e),
  stampFileId: id(0x57a3),
  footer: 'Merci de votre visite\nÀ bientôt',
  paymentInstructions: null,
  receiptPaper: '58mm',
  version: 0,
  ...overrides,
});

export const documentStyleConformance: readonly DocumentsCase[] = [
  {
    name: 'has no style until one is saved, then reads it back at version 1, then 2',
    run: async (subject) => {
      expectEqual(
        await inA(subject, () => subject.styles.getStyle()),
        null,
        'none yet',
      );
      expectEqual(
        await inA(subject, () => subject.styles.saveStyle(style())),
        style({ version: 1 }),
        'first',
      );
      expectEqual(
        await inA(subject, () => subject.styles.getStyle()),
        style({ version: 1 }),
        'read',
      );
      expectEqual(
        await inA(subject, () =>
          subject.styles.saveStyle(
            style({
              logoFileId: null,
              stampFileId: null,
              footer: null,
              version: 1,
            }),
          ),
        ),
        style({
          logoFileId: null,
          stampFileId: null,
          footer: null,
          version: 2,
        }),
        'second',
      );
    },
  },
  {
    name: 'refuses a save from a version that is not the stored one',
    run: async (subject) => {
      await inA(subject, () => subject.styles.saveStyle(style()));
      for (const version of [0, 2]) {
        await expectDomainError(
          () =>
            inA(subject, () => subject.styles.saveStyle(style({ version }))),
          DOCUMENT_ERRORS.CHANGED_MEANWHILE,
        );
      }
    },
  },
  {
    name: 'one business never sees another’s style',
    run: async (subject) => {
      await inA(subject, () => subject.styles.saveStyle(style()));
      for (const other of [B, C]) {
        await subject.unitOfWork.tenant(other, async () => {
          expectEqual(await subject.styles.getStyle(), null, 'none');
          expectEqual(
            await subject.styles.saveStyle(style({ accentColour: '#000000' })),
            style({ accentColour: '#000000', version: 1 }),
            'its own',
          );
        });
      }
      expectEqual(
        await inA(subject, () => subject.styles.getStyle()),
        style({ version: 1 }),
        'kept',
      );
    },
  },
];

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

/**
 * What a till asks of layouts offline, after the server set the style. Run
 * on every storage, it must give LAYOUT_PARITY_TRANSCRIPT.
 */
export const runLayoutParityScenario = async (
  subject: DocumentsStorageSubject,
): Promise<string[]> => {
  const layouts = createLayouts({
    ...subject,
    profiles: createFixedLayoutProfiles([], [id(0xf11e), id(0x57a3)]),
    gate: createFakeDocumentsGate(),
  });
  const on = { scope: A, actor: OWNER };
  const before = await layouts.getStyle(on);
  const saved = style();
  const wanted = {
    accentColour: saved.accentColour,
    logoFileId: saved.logoFileId,
    stampFileId: saved.stampFileId,
    footer: saved.footer,
    paymentInstructions: saved.paymentInstructions,
    receiptPaper: saved.receiptPaper,
  };
  await layouts.setStyle({ ...on, style: wanted, version: before.version });
  const after = await layouts.getStyle(on);
  const html = await layouts.renderDocument({
    scope: A,
    content: RECEIPT,
    locale: 'fr',
    logoSrc: null,
  });
  return [
    `before: v${before.version} ${before.accentColour} ${before.receiptPaper}`,
    `after: v${after.version} ${after.accentColour} ${after.receiptPaper} logo ${after.logoFileId === null ? 'none' : 'set'} stamp ${after.stampFileId === null ? 'none' : 'set'}`,
    `rendered: ${html.includes('data-paper="58mm"') ? '58mm' : 'other'} | ${html.includes('POS-D01-000001') ? 'provisional number' : 'no number'} | ${html.includes('Merci de votre visite<br>À bientôt') ? 'footer' : 'no footer'}`,
  ];
};

export const LAYOUT_PARITY_TRANSCRIPT: readonly string[] = [
  `before: v0 ${DEFAULT_STYLE.accentColour} ${DEFAULT_STYLE.receiptPaper}`,
  'after: v1 #1F6FEB 58mm logo set stamp set',
  'rendered: 58mm | provisional number | footer',
];

const link = (n: number, overrides: Partial<ShareLink> = {}): ShareLink => ({
  id: id(0x1100 + n),
  documentType: 'sales.invoice',
  documentId: id(0xd001),
  createdBy: id(0xa1),
  createdAt: `2026-03-15T09:00:0${n}.000Z`,
  revokedAt: null,
  revokedBy: null,
  opens: 0,
  lastOpenedAt: null,
  ...overrides,
});

export const shareRepositoryConformance: readonly DocumentsCase[] = [
  {
    name: 'stores links and lists a document’s, oldest first, counting those not revoked',
    run: async (subject) => {
      await inA(subject, async () => {
        // The later id was made first: oldest first is by time, not id.
        await subject.shares.insertLink(link(1));
        await subject.shares.insertLink(
          link(2, { createdAt: '2026-03-15T08:00:00.000Z' }),
        );
        await subject.shares.insertLink(link(3, { documentId: id(0xd002) }));
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.shares.listLinks('sales.invoice', id(0xd001)),
          [link(2, { createdAt: '2026-03-15T08:00:00.000Z' }), link(1)],
          'listed',
        );
        expectEqual(
          await subject.shares.findLink(link(3).id),
          link(3, { documentId: id(0xd002) }),
          'found',
        );
        expectEqual(await subject.shares.findLink(id(0x1199)), null, 'none');
        expectEqual(
          await subject.shares.countActive('sales.invoice', id(0xd001)),
          2,
          'active',
        );
        expectEqual(
          await subject.shares.countActive('sales.quote', id(0xd001)),
          0,
          'another type',
        );
      });
    },
  },
  {
    name: 'revokes a link once, keeping who and when, and counts openings',
    run: async (subject) => {
      await inA(subject, () => subject.shares.insertLink(link(1)));
      await inA(subject, async () => {
        await subject.shares.revoke(
          link(1).id,
          '2026-03-16T10:00:00.000Z',
          id(0xa2),
        );
        await subject.shares.revoke(
          link(1).id,
          '2026-03-17T10:00:00.000Z',
          id(0xa3),
        );
      });
      await inA(subject, async () => {
        await subject.shares.recordOpen(link(1).id, '2026-03-16T11:00:00.000Z');
        await subject.shares.recordOpen(link(1).id, '2026-03-16T12:00:00.000Z');
      });
      expectEqual(
        await inA(subject, () => subject.shares.findLink(link(1).id)),
        link(1, {
          revokedAt: '2026-03-16T10:00:00.000Z',
          revokedBy: id(0xa2),
          opens: 2,
          lastOpenedAt: '2026-03-16T12:00:00.000Z',
        }),
        'revoked and opened',
      );
      expectEqual(
        await inA(subject, () =>
          subject.shares.countActive('sales.invoice', id(0xd001)),
        ),
        0,
        'none active',
      );
    },
  },
  {
    name: 'one business never sees or changes another’s links',
    run: async (subject) => {
      await inA(subject, () => subject.shares.insertLink(link(1)));
      await subject.unitOfWork.tenant(B, async () => {
        expectEqual(await subject.shares.findLink(link(1).id), null, 'hidden');
        expectEqual(
          await subject.shares.listLinks('sales.invoice', id(0xd001)),
          [],
          'none listed',
        );
        await subject.shares.revoke(
          link(1).id,
          '2026-03-16T10:00:00.000Z',
          null,
        );
        await subject.shares.recordOpen(link(1).id, '2026-03-16T10:00:00.000Z');
      });
      expectEqual(
        await inA(subject, () => subject.shares.findLink(link(1).id)),
        link(1),
        'untouched',
      );
    },
  },
];

export const sharePointerConformance: readonly DocumentsCase[] = [
  {
    name: 'finds where a token leads, from no business, and nothing for an unknown one',
    run: async (subject) => {
      const pointer = {
        tokenHash: 'hash-1',
        tenantId: A.tenantId,
        businessId: A.businessId,
        linkId: link(1).id,
      };
      await inA(subject, async () => {
        await subject.shares.insertLink(link(1));
        await subject.pointers.put(pointer);
      });
      expectEqual(
        await subject.unitOfWork.system(() => subject.pointers.find('hash-1')),
        pointer,
        'found',
      );
      expectEqual(
        await subject.unitOfWork.system(() => subject.pointers.find('hash-2')),
        null,
        'unknown',
      );
    },
  },
  {
    name: 'writes a pointer only for the business the work runs for, and one token leads to one link',
    run: async (subject) => {
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.pointers.put({
              tokenHash: 'hash-1',
              tenantId: B.tenantId,
              businessId: B.businessId,
              linkId: link(1).id,
            }),
          ),
        'DIRECTORY_SCOPE_MISMATCH',
      );
      await inA(subject, async () => {
        await subject.shares.insertLink(link(1));
        await subject.pointers.put({
          tokenHash: 'hash-1',
          tenantId: A.tenantId,
          businessId: A.businessId,
          linkId: link(1).id,
        });
      });
      await expectDomainError(
        () =>
          subject.unitOfWork.tenant(B, () =>
            subject.pointers.put({
              tokenHash: 'hash-1',
              tenantId: B.tenantId,
              businessId: B.businessId,
              linkId: link(2).id,
            }),
          ),
        DOCUMENT_ERRORS.FIELD_INVALID,
      );
    },
  },
  {
    name: 'forgets a pointer whose business’s work failed',
    run: async (subject) => {
      await expectDomainError(
        () =>
          inA(subject, async () => {
            await subject.shares.insertLink(link(1));
            await subject.pointers.put({
              tokenHash: 'hash-1',
              tenantId: A.tenantId,
              businessId: A.businessId,
              linkId: link(1).id,
            });
            throw new DomainError('TEST_FAILED_AFTER', 'The rest failed.', {
              kind: 'invariant',
            });
          }),
        'TEST_FAILED_AFTER',
      );
      expectEqual(
        await subject.unitOfWork.system(() => subject.pointers.find('hash-1')),
        null,
        'gone',
      );
    },
  },
];

const sending = (
  n: number,
  overrides: Partial<DocumentSend> = {},
): DocumentSend => ({
  id: id(0x2200 + n),
  requestId: `request-${n}`,
  documentType: 'sales.invoice',
  documentId: id(0xd001),
  linkId: id(0x1100 + n),
  channel: 'whatsapp',
  to: '+237•••••001',
  status: 'PENDING',
  errorCode: null,
  providerMessageId: null,
  createdBy: id(0xa1),
  createdAt: `2026-03-15T09:00:0${n}.000Z`,
  settledAt: null,
  ...overrides,
});

export const sendRepositoryConformance: readonly DocumentsCase[] = [
  {
    name: 'stores sendings, finds one by its request, and lists a document’s oldest first',
    run: async (subject) => {
      const early = sending(2, {
        createdAt: '2026-03-15T08:00:00.000Z',
        channel: 'own_email',
        to: null,
        status: 'PREPARED',
        settledAt: '2026-03-15T08:00:00.000Z',
      });
      await inA(subject, async () => {
        await subject.sends.insertSend(sending(1));
        await subject.sends.insertSend(early);
        await subject.sends.insertSend(sending(3, { documentId: id(0xd002) }));
      });
      await inA(subject, async () => {
        expectEqual(
          await subject.sends.listSends('sales.invoice', id(0xd001)),
          [early, sending(1)],
          'listed',
        );
        expectEqual(
          await subject.sends.findSendByRequest('request-1'),
          sending(1),
          'found',
        );
        expectEqual(
          await subject.sends.findSendByRequest('request-9'),
          null,
          'none',
        );
      });
    },
  },
  {
    name: 'takes a request id once in a business',
    run: async (subject) => {
      await inA(subject, () => subject.sends.insertSend(sending(1)));
      await expectDomainError(
        () =>
          inA(subject, () =>
            subject.sends.insertSend(sending(2, { requestId: 'request-1' })),
          ),
        DOCUMENT_ERRORS.FIELD_INVALID,
      );
      // Another business may use the same request id.
      await subject.unitOfWork.tenant(B, () =>
        subject.sends.insertSend(sending(1, { id: id(0x2299) })),
      );
    },
  },
  {
    name: 'saves how a sending ended, and nothing else about it',
    run: async (subject) => {
      await inA(subject, () => subject.sends.insertSend(sending(1)));
      const ended = sending(1, {
        status: 'ACCEPTED',
        providerMessageId: 'provider-1',
        settledAt: '2026-03-15T09:00:05.000Z',
        // Not saved: a sending's document and address never change.
        to: 'changed',
        documentId: id(0xd009),
      });
      await inA(subject, () => subject.sends.settleSend(ended));
      expectEqual(
        await inA(subject, () => subject.sends.findSendByRequest('request-1')),
        sending(1, {
          status: 'ACCEPTED',
          providerMessageId: 'provider-1',
          settledAt: '2026-03-15T09:00:05.000Z',
        }),
        'settled',
      );
      await inA(subject, () =>
        subject.sends.settleSend(
          sending(1, {
            status: 'FAILED',
            errorCode: 'COMMS_PROVIDER_REJECTED',
            settledAt: '2026-03-15T09:00:06.000Z',
          }),
        ),
      );
      expectEqual(
        (await inA(subject, () => subject.sends.findSendByRequest('request-1')))
          ?.errorCode,
        'COMMS_PROVIDER_REJECTED',
        'failed',
      );
    },
  },
  {
    name: 'one business never sees or settles another’s sendings',
    run: async (subject) => {
      await inA(subject, () => subject.sends.insertSend(sending(1)));
      await subject.unitOfWork.tenant(B, async () => {
        expectEqual(
          await subject.sends.findSendByRequest('request-1'),
          null,
          'hidden',
        );
        expectEqual(
          await subject.sends.listSends('sales.invoice', id(0xd001)),
          [],
          'none',
        );
        await subject.sends.settleSend(
          sending(1, {
            status: 'FAILED',
            settledAt: '2026-03-15T10:00:00.000Z',
          }),
        );
      });
      expectEqual(
        await inA(subject, () => subject.sends.findSendByRequest('request-1')),
        sending(1),
        'untouched',
      );
    },
  },
];
