import type { ContactsService } from '@hk/core/contacts/application';
import type { LayoutService } from '@hk/core/documents/application';
import {
  createFileService,
  type ByteStream,
  type CreateStreamHasher,
  type FileCleanups,
  type FileRecords,
  type FileService,
  type FileStorage,
  type OpenedFile,
  type UnitOfWork,
} from '@hk/core/files/application';
import { FILE_ERRORS, type FileRecord } from '@hk/core/files/domain';
import { DomainError, isDomainError, type Clock } from '@hk/platform/universal';

/**
 * Files over HTTP (ADR 0112). A file is read only through what owns it:
 * the logo and the company stamp through the document style, an identity document through its
 * contact. Whoever uploaded a file may see what it is, never its bytes:
 * the app that sent them has them already.
 */

/** Who is acting, in which business. */
interface InBusiness {
  scope: { tenantId: string; businessId: string };
  actor: {
    userId: string;
    isOwner: boolean;
    permissions: readonly string[];
  };
}

/** The purposes a person may upload for. Imports and exports are made by core. */
export const UPLOAD_PURPOSES = ['image', 'attachment'] as const;

export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export const FILE_ACCESS_ERRORS = {
  /** Core has no object store: nothing can be stored or read. */
  UNAVAILABLE: 'FILES_UNAVAILABLE',
} as const;

export interface FileAccess {
  /**
   * Stores a file a member of the business sends. Its type is decided from
   * its bytes; the size limit is kept while they pass.
   */
  upload(
    input: InBusiness & {
      purpose: UploadPurpose;
      name: string;
      declaredType: string;
      body: ByteStream;
    },
  ): Promise<FileRecord>;
  /** What a file is, for the person who uploaded it. Not found for anyone else. */
  describe(input: InBusiness & { fileId: string }): Promise<FileRecord>;
  /** The logo of the document style: `documents:view`. */
  logo(input: InBusiness): Promise<OpenedFile>;
  /** The company stamp of the document style: `documents:view` (ADR 0117). */
  stamp(input: InBusiness): Promise<OpenedFile>;
  /**
   * A scan or photo of a contact's identity document: `contacts:view` and
   * `contacts:kyc`. Only a file the contact's KYC names is found.
   */
  kycFile(
    input: InBusiness & { contactId: string; fileId: string },
  ): Promise<OpenedFile>;
  /** The logo as a data URL for a page, or null when there is none to show. */
  logoDataUrl(input: InBusiness): Promise<string | null>;
  /** The company stamp the same way. */
  stampDataUrl(input: InBusiness): Promise<string | null>;
}

/** The images the document style holds. */
type StyleImage = 'logoFileId' | 'stampFileId';

const notFound = (): DomainError =>
  new DomainError(FILE_ERRORS.NOT_FOUND, 'The file was not found.', {
    kind: 'not-found',
  });

const unavailable = (): DomainError =>
  new DomainError(
    FILE_ACCESS_ERRORS.UNAVAILABLE,
    'Files cannot be stored or read right now.',
    { kind: 'invariant' },
  );

const readAll = async (body: ByteStream): Promise<Buffer> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
};

export const createFileAccess = (options: {
  /** Null when core has no object store: every call is then refused. */
  storage: FileStorage | null;
  createHasher: CreateStreamHasher;
  records: FileRecords;
  cleanups: FileCleanups;
  unitOfWork: UnitOfWork;
  clock: Clock;
  newId: () => string;
  layouts: Pick<LayoutService, 'getStyle'>;
  contacts: Pick<ContactsService, 'getContact'>;
}): FileAccess => {
  const service: FileService | null =
    options.storage === null
      ? null
      : createFileService({
          storage: options.storage,
          records: options.records,
          cleanups: options.cleanups,
          unitOfWork: options.unitOfWork,
          createHasher: options.createHasher,
          clock: options.clock,
          newId: options.newId,
        });
  const files = (): FileService => {
    if (service === null) throw unavailable();
    return service;
  };

  // Each owner is asked first, in its own unit of work; the bytes are read
  // after it ends, never inside a transaction.
  const styleImage = async (
    input: InBusiness,
    field: StyleImage,
  ): Promise<OpenedFile> => {
    const fileId = (await options.layouts.getStyle(input))[field];
    if (fileId === null) throw notFound();
    return files().open(input.scope, fileId);
  };

  const styleImageDataUrl = async (
    input: InBusiness,
    field: StyleImage,
  ): Promise<string | null> => {
    if (service === null) return null;
    const fileId = (await options.layouts.getStyle(input))[field];
    if (fileId === null) return null;
    try {
      const opened = await service.open(input.scope, fileId);
      const bytes = await readAll(opened.body);
      return `data:${opened.record.contentType};base64,${bytes.toString('base64')}`;
    } catch (error) {
      // An image removed since the style was saved: the page shows none.
      if (
        isDomainError(error) &&
        (error.code === FILE_ERRORS.NOT_FOUND ||
          error.code === FILE_ERRORS.OBJECT_NOT_FOUND)
      ) {
        return null;
      }
      throw error;
    }
  };

  const access: FileAccess = {
    upload: (input) =>
      files().upload(input.scope, {
        purpose: input.purpose,
        name: input.name,
        declaredType: input.declaredType,
        body: input.body,
        createdBy: input.actor.userId,
      }),

    describe: async (input) => {
      const record = await files().describe(input.scope, input.fileId);
      if (record.createdBy !== input.actor.userId) throw notFound();
      return record;
    },

    logo: (input) => styleImage(input, 'logoFileId'),
    stamp: (input) => styleImage(input, 'stampFileId'),

    kycFile: async (input) => {
      const contact = await options.contacts.getContact(input);
      const kyc = contact.kyc;
      const named =
        kyc !== null &&
        (kyc.documentFileIds.includes(input.fileId) ||
          kyc.photoFileId === input.fileId);
      if (!named) throw notFound();
      return files().open(input.scope, input.fileId);
    },

    logoDataUrl: (input) => styleImageDataUrl(input, 'logoFileId'),
    stampDataUrl: (input) => styleImageDataUrl(input, 'stampFileId'),
  };
  return access;
};
