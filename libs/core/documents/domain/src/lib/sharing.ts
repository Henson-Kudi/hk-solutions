import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import { DOCUMENT_ERRORS } from './errors';

/**
 * Sharing a document by link (ADR 0042).
 *
 * A link is a long random token: 256 bits, written in URL-safe base64
 * after a prefix, `hkd_…`. Only its SHA-256 is stored, so the database
 * cannot give a link away. A link works until the business revokes it
 * (decided by Henson). It shows the document as it is now, so a document
 * voided after sharing is shown stamped VOIDED.
 */

export const SHARE_RULES = {
  /** The most links a document may have that are not revoked. */
  maxActivePerDocument: 50,
} as const;

export const SHARE_TOKEN_PREFIX = 'hkd_';

/** `hkd_` and 43 URL-safe base64 characters: 256 bits. */
const SHARE_TOKEN = /^hkd_[A-Za-z0-9_-]{43}$/;

/** A link the business made for a document. */
export interface ShareLink {
  id: string;
  documentType: string;
  documentId: string;
  /** Who made it; null when a product made it on its own. */
  createdBy: string | null;
  /** ISO timestamp. */
  createdAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  /** How many times it was opened. Who opened it is not recorded. */
  opens: number;
  lastOpenedAt: string | null;
}

/** Where a token leads: the business and the link, and nothing else. */
export interface SharePointer {
  tokenHash: string;
  tenantId: string;
  businessId: string;
  linkId: string;
}

const notFound = (): DomainError =>
  new DomainError(
    DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    'This link does not lead to a document.',
    { kind: 'not-found' },
  );

/**
 * A token from a link as someone opened it. Anything that is not a token
 * is refused as not found, exactly like a revoked or unknown link: the
 * answer says nothing about which links exist.
 */
export const parseShareToken = (value: unknown): Result<string> =>
  typeof value === 'string' && SHARE_TOKEN.test(value)
    ? ok(value)
    : err(notFound());

/** The address of a link: `https://app.example/d/hkd_…`. */
export const shareUrlOf = (publicBaseUrl: string, token: string): string =>
  `${publicBaseUrl.replace(/\/+$/, '')}/d/${token}`;

/** Whether a link still opens. */
export const isActive = (link: ShareLink): boolean => link.revokedAt === null;
