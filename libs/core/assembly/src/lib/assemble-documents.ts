import type { AuditLog } from '@hk/core/audit/application';
import { formatPhoneForPrint } from '@hk/core/comms/domain';
import type {
  Actor,
  BusinessScope,
  DocumentsAudit,
  DocumentsUnitOfWork,
  LayoutProfiles,
  LayoutService,
  NumberingProfiles,
  NumberingService,
  PdfRenderer,
  RenderedPage,
} from '@hk/core/documents/application';
import {
  DEFAULT_SERIES,
  defaultSeriesOf,
  labelOf,
  pdfFailure,
  renderNumber,
  type DefaultSeries,
  type DocumentContent,
  type DocumentLine,
  type LegalRule,
  type PrintRule,
  type SellerBlock,
  type Series,
  type TaxSummaryLine,
} from '@hk/core/documents/domain';
import type { FileRecord } from '@hk/core/files/domain';
import {
  addressLines,
  type Address,
  type CountryPack,
} from '@hk/country-packs/kernel';
import { requireTenantContext } from '@hk/platform/db';
import {
  Decimal,
  localize,
  Money,
  type Locale,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';

/**
 * What core/documents asks of the rest of core (ADR 0040, ADR 0041, ADR
 * 0111), put together from the parts that answer it. Every call runs
 * inside the unit of work the asking use case has open.
 */

type DocumentsPack = Pick<
  CountryPack,
  'address' | 'business' | 'currencies' | 'documents' | 'fiscal' | 'tax'
>;

interface PackFinder {
  find(code: string): Result<DocumentsPack>;
}

interface BusinessOf {
  current(): Promise<{
    name: string;
    legalName: string | null;
    country: string;
    currency: string;
    registration: Readonly<Record<string, string>>;
  }>;
}

const packOf = (packs: PackFinder, country: string): DocumentsPack => {
  const pack = packs.find(country);
  if (!pack.ok) throw pack.error;
  return pack.value;
};

/**
 * The document types the law numbers in one unbroken sequence, from the
 * pack of the business's country; and the code of each of its branches.
 */
export const createPackNumberingProfiles = (options: {
  business: Pick<BusinessOf, 'current'>;
  packs: PackFinder;
  branches: { findById(id: string): Promise<{ code: string } | null> };
}): NumberingProfiles => ({
  legalRules: async () => {
    const { country } = await options.business.current();
    return packOf(options.packs, country).fiscal.legalNumbering.map(
      ({ documentType, gapFree, resets }): LegalRule => ({
        documentType,
        gapFree,
        resets,
      }),
    );
  },
  branchCode: async (branchId) =>
    (await options.branches.findById(branchId))?.code ?? null,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the law makes the business's documents show, from its pack, with
 * the label of each field; and whether a logo is a stored image of the
 * business.
 */
export const createPackLayoutProfiles = (options: {
  business: Pick<BusinessOf, 'current'>;
  packs: PackFinder;
  files: {
    find(
      scope: { tenantId: string; businessId: string },
      id: string,
    ): Promise<Pick<FileRecord, 'status' | 'contentType'> | null>;
  };
}): LayoutProfiles => ({
  printRules: async () => {
    const { country } = await options.business.current();
    const pack = packOf(options.packs, country);
    const labels = new Map<string, LocalizedText>(
      pack.business.registrationFields.map(({ key, label }) => [key, label]),
    );
    const fieldOf = (key: string) => ({
      key,
      label: labels.get(key) ?? {
        en: key.toUpperCase(),
        fr: key.toUpperCase(),
      },
    });
    return (pack.documents?.rules ?? []).map((rule): PrintRule => ({
      documentType: rule.documentType,
      appliesWhen: rule.appliesWhen ?? null,
      title: rule.title,
      sellerFields: rule.sellerFields.map(fieldOf),
      buyerFields: rule.buyerFields.map(fieldOf),
      exemptWording: rule.exemptWording ?? null,
    }));
  },
  imageExists: async (fileId) => {
    // An id that is not one is no file: the table would refuse to look.
    if (!UUID.test(fileId)) return false;
    const { tenantId, businessId } = requireTenantContext();
    const file = await options.files.find({ tenantId, businessId }, fileId);
    return (
      file !== null &&
      file.status === 'stored' &&
      file.contentType.startsWith('image/')
    );
  },
});

export const createDocumentsAudit = (
  log: Pick<AuditLog, 'record'>,
): DocumentsAudit => ({
  record: async (scope, event) => {
    await log.record(scope, {
      actor:
        event.actorUserId === null
          ? { type: 'system', id: null }
          : { type: 'user', id: event.actorUserId },
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      details: event.details,
    });
  },
});

/** Answers every PDF with "not now" when core has no PDF service (ADR 0111). */
export const createNoPdfRenderer = (): PdfRenderer => ({
  htmlToPdf: async () => {
    throw pdfFailure('later');
  },
});

/** The documents a sample can be made of (ADR 0111). */
export const PREVIEW_DOCUMENT_TYPES = [
  'sales.invoice',
  'sales.receipt',
] as const;
export type PreviewDocumentType = (typeof PREVIEW_DOCUMENT_TYPES)[number];

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

export interface DocumentSeriesOverview {
  /** The series the business set, business-wide or for a branch. */
  series: Series[];
  /** What each document type HK knows is numbered with until one is set. */
  defaults: (DefaultSeries & { documentType: string })[];
}

export type PreviewInput = InBusiness & {
  documentType: PreviewDocumentType;
  locale: Locale;
  branchId?: string | null;
};

export interface DocumentSettings {
  /** The series set, and the defaults: `documents:view`. */
  series(input: InBusiness): Promise<DocumentSeriesOverview>;
  /**
   * A sample document in the business's style, as a page: `documents:view`.
   * Its seller block is the branch's details when `branchId` is given, each
   * detail the branch has not set being the business's.
   */
  previewPage(input: PreviewInput): Promise<RenderedPage>;
  /** The same sample as a PDF. Made after the page's transaction ends. */
  previewPdf(input: PreviewInput): Promise<Uint8Array>;
}

/**
 * The details a seller block prints (ADR 0115): the branch's where it set
 * them, else the business's, as tenancy's settings resolve them.
 */
export interface SellerDetails {
  address: Address | null;
  /** E.164. */
  phone: string | null;
  email: string | null;
  /** With its scheme: "https://example.com". */
  website: string | null;
}

/**
 * The seller block of a document, from what is stored (ADR 0117): the
 * legal name, or the trading name when there is none; the address the way
 * the country writes one; the phone, grouped as the country groups it; the
 * email; the website without "https://"; and the registration values,
 * which the country's print rule picks from.
 */
export const sellerBlockOf = (options: {
  business: Pick<
    Awaited<ReturnType<BusinessOf['current']>>,
    'name' | 'legalName' | 'registration'
  >;
  details: SellerDetails | null;
  pack: Pick<DocumentsPack, 'address'>;
  locale: Locale;
}): SellerBlock => {
  const { business, details, pack, locale } = options;
  const lines =
    details === null
      ? []
      : [
          ...(details.address === null
            ? []
            : addressLines(pack.address, details.address, locale)),
          ...(details.phone === null
            ? []
            : [formatPhoneForPrint(details.phone)]),
          ...(details.email === null ? [] : [details.email]),
          ...(details.website === null
            ? []
            : [details.website.replace(/^https:\/\//, '')]),
        ];
  return {
    name: business.legalName ?? business.name,
    lines,
    registration: business.registration,
  };
};

/** What a sample is sold: the label, the quantity and the unit price. */
const SAMPLE_LINES = [
  { label: 'sampleGoods', quantity: '2', unitPrice: '5000' },
  { label: 'sampleService', quantity: '1', unitPrice: '12500' },
] as const;

/**
 * A made-up document in the business's own name, currency, numbering and
 * tax (ADR 0111): what its documents will look like. Stamped SAMPLE, so it
 * can never pass for a real one. Its tax is the pack's: the code a new
 * item of the business is proposed, worked out by the pack's engine.
 */
export const sampleDocument = (options: {
  documentType: PreviewDocumentType;
  locale: Locale;
  today: string;
  number: string;
  business: Awaited<ReturnType<BusinessOf['current']>>;
  pack: DocumentsPack;
  /** The block printed for the seller: see sellerBlockOf. */
  seller: SellerBlock;
}): DocumentContent => {
  const { documentType, locale, today, number, business, pack, seller } =
    options;
  const { currency, registration } = business;
  const { tax } = pack;
  const taxCode = tax.isLiable(registration)
    ? tax.defaultSaleCode
    : tax.notLiableCode;
  const code = tax.codes.find((one) => one.code === taxCode);
  const calculated = tax.calculate({
    date: today,
    direction: 'sale',
    lines: SAMPLE_LINES.map((line, index) => ({
      id: String(index),
      net: Money.of(
        Decimal.from(line.quantity).times(line.unitPrice),
        currency,
      ),
      taxCode,
    })),
  });
  if (!calculated.ok) throw calculated.error;
  const { lines: taxed, totalNet, totalTax, totalGross } = calculated.value;

  const lines = SAMPLE_LINES.map((line, index): DocumentLine => {
    const result = taxed[index];
    const rate = result.components.reduce(
      (sum, component) => sum.plus(component.rate),
      Decimal.ZERO,
    );
    return {
      description: labelOf(line.label, locale),
      quantity: line.quantity,
      unit: null,
      unitPrice: line.unitPrice,
      discount: null,
      taxRate: result.tax.isZero() ? null : rate.toString(),
      exempt: code?.treatment === 'exempt',
      amount: result.net.amount.toString(),
    };
  });

  // One summary line per component the tax charged, in the code's order.
  const taxes = (code?.components ?? []).flatMap(
    (component): TaxSummaryLine[] => {
      const charged = taxed.flatMap((line) =>
        line.components
          .filter((one) => one.key === component.key)
          .map((one) => ({ net: line.net, amount: one.amount })),
      );
      const amount = Money.sum(
        currency,
        charged.map((one) => one.amount),
      );
      if (amount.isZero()) return [];
      return [
        {
          label: localize(component.name, locale),
          base: Money.sum(
            currency,
            charged.map((one) => one.net),
          ).amount.toString(),
          amount: amount.amount.toString(),
        },
      ];
    },
  );

  const receipt = documentType === 'sales.receipt';
  return {
    documentType,
    status: 'SAMPLE',
    number,
    provisionalNumber: null,
    issuedOn: today,
    dueOn: null,
    suppliedOn: null,
    currency,
    minorUnits: pack.currencies.minorUnits[currency] ?? 2,
    seller,
    buyer: receipt
      ? null
      : { name: labelOf('sampleCustomer', locale), lines: [], taxIds: {} },
    lines,
    taxes,
    totals: {
      net: totalNet.amount.toString(),
      tax: totalTax.amount.toString(),
      gross: totalGross.amount.toString(),
      paid: receipt ? totalGross.amount.toString() : null,
      balance: null,
    },
    notes: labelOf('sampleNote', locale),
  };
};

/**
 * Numbering and style as a person sets them (ADR 0111), over the
 * documents use cases. Each answer asks numbering or layouts first, so the
 * person's access is checked by the use case, in the business's unit of
 * work.
 */
export const createDocumentSettings = (options: {
  numbering: NumberingService;
  layouts: LayoutService;
  renderer: PdfRenderer;
  numberingProfiles: NumberingProfiles;
  unitOfWork: DocumentsUnitOfWork;
  business: BusinessOf;
  packs: PackFinder;
  today: () => Promise<string>;
  /**
   * The style's logo as a data URL, or null for none (ADR 0112). Asked
   * before the page's unit of work: its bytes are read outside any
   * transaction.
   */
  logoDataUrl?: (input: InBusiness) => Promise<string | null>;
  /** The style's company stamp the same way (ADR 0117). */
  stampDataUrl?: (input: InBusiness) => Promise<string | null>;
  /**
   * The details the seller block prints: the branch's, each unset one the
   * business's, or the business's when no branch is given. Asked before
   * the page's unit of work: they are tenancy's, read in its own. Left
   * out: the block holds the name and registration numbers only.
   */
  sellerDetails?: (
    input: InBusiness & { branchId: string | null },
  ) => Promise<SellerDetails>;
}): DocumentSettings => {
  const { numbering, layouts, renderer, numberingProfiles, unitOfWork } =
    options;

  const settings: DocumentSettings = {
    series: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const series = await numbering.listSeries(input);
        const legal = await numberingProfiles.legalRules();
        const defaults = Object.keys(DEFAULT_SERIES).map((documentType) => ({
          documentType,
          ...defaultSeriesOf(
            documentType,
            legal.find((rule) => rule.documentType === documentType) ?? null,
          ),
        }));
        return { series, defaults };
      }),

    previewPage: async (input) => {
      const logoSrc = (await options.logoDataUrl?.(input)) ?? null;
      const stampSrc = (await options.stampDataUrl?.(input)) ?? null;
      const details =
        (await options.sellerDetails?.({
          ...input,
          branchId: input.branchId ?? null,
        })) ?? null;
      return unitOfWork.tenant(input.scope, async () => {
        const { series, defaults } = await settings.series(input);
        const business = await options.business.current();
        const pack = packOf(options.packs, business.country);
        const today = await options.today();
        const format =
          series.find(
            (one) =>
              one.documentType === input.documentType && one.branchId === null,
          )?.format ??
          (defaults.find((one) => one.documentType === input.documentType)
            ?.format as string);
        const content = sampleDocument({
          documentType: input.documentType,
          locale: input.locale,
          today,
          number: renderNumber(format, {
            date: today,
            branchCode: '',
            sequence: 1,
          }),
          business,
          pack,
          seller: sellerBlockOf({
            business,
            details,
            pack,
            locale: input.locale,
          }),
        });
        return layouts.renderPage({
          scope: input.scope,
          content,
          locale: input.locale,
          logoSrc,
          stampSrc,
        });
      });
    },

    previewPdf: async (input) => {
      const page = await settings.previewPage(input);
      return renderer.htmlToPdf(page.html, page.paper);
    },
  };
  return settings;
};
