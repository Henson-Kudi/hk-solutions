import { z } from 'zod';

/**
 * Files over HTTP (ADR 0112), under /files, a prefix of the `business`
 * kind.
 *
 * An upload is the file's bytes as the request body, with its type in
 * Content-Type and its purpose and name in the query; not a form. Its type
 * is decided from its bytes, and its size limit kept while they pass: an
 * `image` is PNG, JPEG, WebP or GIF up to 5 MB, an `attachment` PDF, PNG,
 * JPEG, WebP, DOCX or XLSX up to 10 MB. HTML, SVG and XML are never taken.
 *
 * A file is read only through what owns it: the logo and the company
 * stamp at /documents/style/logo and /documents/style/stamp, an identity
 * document under its contact. Whoever uploaded a file may see what it is
 * here, never its bytes; for anyone else it is not found.
 */
export const FILES_PREFIX = '/files';

export const CORE_FILES_ROUTES = {
  /**
   * POST: a new file, from any member of the business. Not idempotent: a
   * retry stores another copy, and the app keeps the id it was answered.
   */
  files: '/files',
  /** GET: what the file is, for the person who uploaded it. */
  file: '/files/:fileId',
} as const;

export const uploadPurpose = z.enum(['image', 'attachment']);

export const uploadQuery = z.strictObject({
  purpose: uploadPurpose,
  /** The name on the uploader's machine; cleaned, its extension the real type's. */
  name: z.string().min(1).max(255).optional(),
});

export const fileView = z.object({
  id: z.string(),
  purpose: z.string(),
  /** Safe to show and to save under. */
  name: z.string(),
  contentType: z.string(),
  /** Bytes. */
  size: z.int().nonnegative(),
  /** SHA-256 of the bytes, 64 hex characters. */
  sha256: z.string(),
  createdAt: z.string(),
});

export type UploadPurpose = z.output<typeof uploadPurpose>;
export type UploadQuery = z.output<typeof uploadQuery>;
export type FileView = z.output<typeof fileView>;
