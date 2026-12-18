import {
  DEFAULT_STYLE,
  DOCUMENT_ERRORS,
  PAPER_SIZES,
  parseDocumentStyle,
  printRuleFor,
  renderDocumentHtml,
  type DocumentContent,
  type DocumentStyle,
  type PaperSize,
  type StyleInput,
} from '@hk/core/documents/domain';
import {
  DomainError,
  isLocale,
  type DomainErrorKind,
  type Locale,
} from '@hk/platform/universal';
import { DOCUMENT_PERMISSIONS } from './numbering';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  DocumentStyleRepository,
  DocumentsAudit,
  DocumentsUnitOfWork,
  LayoutProfiles,
} from './ports';

/**
 * Laying documents out (ADR 0041).
 *
 * A business sets how its documents look; products and apps render a
 * document from its content. Rendering runs anywhere, offline included:
 * a till prints the page, a phone or the desktop saves it as a PDF, and the
 * server turns the same page into a PDF.
 */
export const LAYOUT_USE_CASES = {
  getStyle: { name: 'core.documents.get_style', offline: true },
  setStyle: { name: 'core.documents.set_style', offline: false },
  // Asked by products and apps for a document they may already show.
  renderDocument: { name: 'core.documents.render', offline: true },
} as const;

/** Receipts print on the till's paper; every other document on A4. */
const RECEIPT_TYPES: readonly string[] = ['sales.receipt'];

export interface LayoutOptions {
  styles: DocumentStyleRepository;
  profiles: LayoutProfiles;
  gate: BusinessGate;
  unitOfWork: DocumentsUnitOfWork;
  audit?: DocumentsAudit;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

export interface RenderInput {
  scope: BusinessScope;
  content: DocumentContent;
  locale: unknown;
  /** Absent: A4, or the till's paper for a receipt. */
  paper?: unknown;
  /** The logo as an image data URL, read by the caller from core/files. */
  logoSrc: string | null;
  /** The company stamp, the same way; left out for none. */
  stampSrc?: string | null;
}

/** A document's page and the paper it is laid out for. */
export interface RenderedPage {
  html: string;
  paper: PaperSize;
}

export interface LayoutService {
  /** The business's style, or HK's default until it sets one (version 0). */
  getStyle(input: InBusiness): Promise<DocumentStyle>;
  /** `version` is the one the person saw: 0 for the default. */
  setStyle(
    input: InBusiness & { style: StyleInput; version: number },
  ): Promise<DocumentStyle>;
  /** The document as one HTML page. */
  renderDocument(input: RenderInput): Promise<string>;
  /** The same page, with the paper it was laid out for. */
  renderPage(input: RenderInput): Promise<RenderedPage>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

export const createLayouts = (options: LayoutOptions): LayoutService => {
  const { styles, profiles, gate, unitOfWork, audit } = options;

  const within = <T>(
    input: InBusiness,
    needed: string,
    action: () => Promise<T>,
  ): Promise<T> =>
    unitOfWork.tenant(input.scope, async () => {
      await gate.enter(input.actor);
      if (!input.actor.isOwner && !input.actor.permissions.includes(needed)) {
        throw failure(
          DOCUMENT_ERRORS.ACCESS_DENIED,
          'You do not have access to do this.',
          'forbidden',
        );
      }
      return action();
    });

  const current = async (): Promise<DocumentStyle> =>
    (await styles.getStyle()) ?? DEFAULT_STYLE;

  const service: LayoutService = {
    renderDocument: async (input) => (await service.renderPage(input)).html,
    getStyle: (input) => within(input, DOCUMENT_PERMISSIONS.view, current),

    setStyle: (input) =>
      within(input, DOCUMENT_PERMISSIONS.configure, async () => {
        const parsed = parseDocumentStyle(input.style);
        if (!parsed.ok) throw parsed.error;
        const before = await current();
        if (before.version !== input.version) {
          throw failure(
            DOCUMENT_ERRORS.CHANGED_MEANWHILE,
            'Someone else changed it first. Read it again and retry.',
            'conflict',
          );
        }
        const next = parsed.value;
        // An image newly chosen must be one stored in the business.
        for (const field of ['logoFileId', 'stampFileId'] as const) {
          const fileId = next[field];
          if (
            fileId !== null &&
            fileId !== before[field] &&
            !(await profiles.imageExists(fileId))
          ) {
            throw failure(
              DOCUMENT_ERRORS.FIELD_INVALID,
              'A field is not valid.',
              'validation',
              { field, reason: 'not_found' },
            );
          }
        }
        const saved = await styles.saveStyle({
          ...next,
          version: before.version,
        });
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
          (key) => next[key] !== before[key],
        );
        await audit?.record(input.scope, {
          actorUserId: input.actor.userId,
          action: before.version === 0 ? 'create' : 'update',
          entityType: 'core.document_style',
          entityId: input.scope.businessId,
          // What changed, not the texts: a footer may hold a phone number.
          details: { changed },
        });
        return saved;
      }),

    renderPage: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        if (!isLocale(input.locale)) {
          throw failure(
            DOCUMENT_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'locale',
              reason: 'invalid',
            },
          );
        }
        const locale: Locale = input.locale;
        if (
          input.paper !== undefined &&
          !(PAPER_SIZES as readonly unknown[]).includes(input.paper)
        ) {
          throw failure(
            DOCUMENT_ERRORS.FIELD_INVALID,
            'A field is not valid.',
            'validation',
            {
              field: 'paper',
              reason: 'invalid',
            },
          );
        }
        const style = await current();
        const paper: PaperSize =
          (input.paper as PaperSize | undefined) ??
          (RECEIPT_TYPES.includes(input.content.documentType)
            ? style.receiptPaper
            : 'a4');
        const rule = printRuleFor(
          await profiles.printRules(),
          input.content.documentType,
          input.content.seller.registration,
        );
        const html = renderDocumentHtml(input.content, {
          locale,
          paper,
          style,
          rule,
          logoSrc: input.logoSrc,
          stampSrc: input.stampSrc ?? null,
        });
        return { html, paper };
      }),
  };
  return service;
};
