import {
  DOCUMENT_ERRORS,
  SHARE_RULES,
  isActive,
  parseDocumentType,
  parseShareToken,
  shareUrlOf,
  type ShareLink,
} from '@hk/core/documents/domain';
import { DomainError, type DomainErrorKind } from '@hk/platform/universal';
import type { LayoutService, RenderedPage } from './layouts';
import type {
  BusinessScope,
  DocumentSource,
  DocumentsAudit,
  DocumentsClock,
  DocumentsUnitOfWork,
  SharePointers,
  ShareRepository,
  ShareTokens,
} from './ports';

/**
 * Sharing documents by link (ADR 0042).
 *
 * A product shares a document a person may already see: the product
 * checks that person's permission, and documents makes the link. Whoever
 * has the link sees the document as it is now, without signing in, until
 * the business revokes the link.
 */
export const SHARING_USE_CASES = {
  shareDocument: { name: 'core.documents.share', offline: false },
  listShares: { name: 'core.documents.list_shares', offline: false },
  revokeShare: { name: 'core.documents.revoke_share', offline: false },
  // Public: whoever holds the link, signed in or not.
  openShared: { name: 'core.documents.open_shared', offline: false },
} as const;

export interface SharingOptions {
  shares: ShareRepository;
  pointers: SharePointers;
  tokens: ShareTokens;
  source: DocumentSource;
  layouts: LayoutService;
  unitOfWork: DocumentsUnitOfWork;
  clock: DocumentsClock;
  /** Makes link ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Where links open: "https://app.example". */
  publicBaseUrl: string;
  audit?: DocumentsAudit;
}

/** A call from a product: the business, and the person it acts for. */
interface FromProduct {
  scope: BusinessScope;
  /** Null when the product acts on its own. */
  actorUserId: string | null;
}

export interface SharedLink {
  link: ShareLink;
  /** The address to send. It is shown once: only its hash is kept. */
  url: string;
}

export interface SharingService {
  shareDocument(
    input: FromProduct & { documentType: string; documentId: string },
  ): Promise<SharedLink>;
  listShares(input: {
    scope: BusinessScope;
    documentType: string;
    documentId: string;
  }): Promise<ShareLink[]>;
  /** Revoked links stay listed. Revoking one again changes nothing. */
  revokeShare(input: FromProduct & { linkId: string }): Promise<ShareLink>;
  /** The document behind a link, as one HTML page. */
  openShared(input: { token: unknown }): Promise<string>;
  /** The same page, with the paper it was laid out for. */
  openSharedPage(input: { token: unknown }): Promise<RenderedPage>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
): DomainError => new DomainError(code, message, { kind });

const notFound = (): DomainError =>
  failure(
    DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    'This link does not lead to a document.',
    'not-found',
  );

export const createSharing = (options: SharingOptions): SharingService => {
  const {
    shares,
    pointers,
    tokens,
    source,
    layouts,
    unitOfWork,
    clock,
    newId,
    publicBaseUrl,
    audit,
  } = options;

  const typeOf = (value: string): string => {
    const parsed = parseDocumentType(value);
    if (!parsed.ok) throw parsed.error;
    return parsed.value;
  };

  const service: SharingService = {
    shareDocument: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const documentType = typeOf(input.documentType);
        const found = await source.contentOf(documentType, input.documentId);
        if (!found) {
          throw failure(
            DOCUMENT_ERRORS.DOCUMENT_NOT_FOUND,
            'There is no such document.',
            'not-found',
          );
        }
        // Neither a draft nor a sample is a document anyone may be sent.
        if (
          found.content.status === 'DRAFT' ||
          found.content.status === 'SAMPLE'
        ) {
          throw failure(
            DOCUMENT_ERRORS.NOT_SHAREABLE,
            'A draft is not shared.',
            'conflict',
          );
        }
        if (
          (await shares.countActive(documentType, input.documentId)) >=
          SHARE_RULES.maxActivePerDocument
        ) {
          throw failure(
            DOCUMENT_ERRORS.TOO_MANY_SHARES,
            'The document has as many open links as it may.',
            'conflict',
          );
        }
        const token = tokens.generate();
        const link: ShareLink = {
          id: newId(),
          documentType,
          documentId: input.documentId,
          createdBy: input.actorUserId,
          createdAt: clock.now(),
          revokedAt: null,
          revokedBy: null,
          opens: 0,
          lastOpenedAt: null,
        };
        await shares.insertLink(link);
        await pointers.put({
          tokenHash: tokens.hash(token),
          tenantId: input.scope.tenantId,
          businessId: input.scope.businessId,
          linkId: link.id,
        });
        await audit?.record(input.scope, {
          actorUserId: input.actorUserId,
          action: 'create',
          entityType: 'core.document_share',
          entityId: link.id,
          details: { documentType, documentId: input.documentId },
        });
        return { link, url: shareUrlOf(publicBaseUrl, token) };
      }),

    listShares: (input) =>
      unitOfWork.tenant(input.scope, () =>
        shares.listLinks(typeOf(input.documentType), input.documentId),
      ),

    revokeShare: (input) =>
      unitOfWork.tenant(input.scope, async () => {
        const link = await shares.findLink(input.linkId);
        if (!link) throw notFound();
        if (!isActive(link)) return link;
        const at = clock.now();
        await shares.revoke(link.id, at, input.actorUserId);
        await audit?.record(input.scope, {
          actorUserId: input.actorUserId,
          action: 'update',
          entityType: 'core.document_share',
          entityId: link.id,
          details: { revoked: true },
        });
        return { ...link, revokedAt: at, revokedBy: input.actorUserId };
      }),

    openShared: async (input) => (await service.openSharedPage(input)).html,

    openSharedPage: async (input) => {
      const token = parseShareToken(input.token);
      if (!token.ok) throw token.error;
      const pointer = await unitOfWork.system(() =>
        pointers.find(tokens.hash(token.value)),
      );
      if (!pointer) throw notFound();
      const scope = {
        tenantId: pointer.tenantId,
        businessId: pointer.businessId,
      };
      return unitOfWork.tenant(scope, async () => {
        const link = await shares.findLink(pointer.linkId);
        if (!link || !isActive(link)) throw notFound();
        const found = await source.contentOf(
          link.documentType,
          link.documentId,
        );
        // A document that is gone, or back to a draft, is not shown.
        if (
          !found ||
          found.content.status === 'DRAFT' ||
          found.content.status === 'SAMPLE'
        ) {
          throw notFound();
        }
        await shares.recordOpen(link.id, clock.now());
        return layouts.renderPage({
          scope,
          content: found.content,
          locale: found.locale,
          logoSrc: found.logoSrc,
          stampSrc: found.stampSrc ?? null,
        });
      });
    },
  };
  return service;
};
