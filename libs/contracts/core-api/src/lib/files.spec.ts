import { CORE_CONTACT_ROUTES } from './contacts';
import { CORE_DOCUMENTS_ROUTES } from './documents';
import {
  CORE_FILES_ROUTES,
  FILES_PREFIX,
  fileView,
  uploadQuery,
} from './files';
import { CORE_PUBLIC_ROUTES } from './gateway';

describe('the files routes', () => {
  it('sit under /files, which the gateway forwards as a business route', () => {
    for (const path of Object.values(CORE_FILES_ROUTES)) {
      expect(path === FILES_PREFIX || path.startsWith(`${FILES_PREFIX}/`)).toBe(
        true,
      );
    }
    expect(CORE_PUBLIC_ROUTES).toContainEqual({
      prefix: FILES_PREFIX,
      kind: 'business',
    });
  });

  it('read bytes only through what owns them', () => {
    expect(CORE_DOCUMENTS_ROUTES.styleLogo).toBe('/documents/style/logo');
    expect(CORE_CONTACT_ROUTES.kycFile).toBe(
      '/contacts/:contactId/kyc/files/:fileId',
    );
    expect(Object.values(CORE_FILES_ROUTES)).not.toContain(
      '/files/:fileId/content',
    );
  });
});

describe('an upload', () => {
  it('names an image or an attachment, and may name the file', () => {
    expect(uploadQuery.parse({ purpose: 'image', name: 'logo.png' })).toEqual({
      purpose: 'image',
      name: 'logo.png',
    });
    expect(uploadQuery.parse({ purpose: 'attachment' })).toEqual({
      purpose: 'attachment',
    });
  });

  it('may not be for an import or an export, which core makes itself', () => {
    expect(uploadQuery.safeParse({ purpose: 'import' }).success).toBe(false);
    expect(uploadQuery.safeParse({ purpose: 'export' }).success).toBe(false);
    expect(uploadQuery.safeParse({}).success).toBe(false);
  });

  it('refuses anything else in the query, and an empty or long name', () => {
    expect(
      uploadQuery.safeParse({ purpose: 'image', size: '10' }).success,
    ).toBe(false);
    expect(uploadQuery.safeParse({ purpose: 'image', name: '' }).success).toBe(
      false,
    );
    expect(
      uploadQuery.safeParse({ purpose: 'image', name: 'a'.repeat(256) })
        .success,
    ).toBe(false);
  });
});

describe('a file as its uploader sees it', () => {
  it('says what it is, never where it is kept nor who else is in the business', () => {
    const view = fileView.parse({
      id: '018f2c1e-7a3b-7c4d-8e5f-60718293a4b5',
      purpose: 'image',
      name: 'logo.png',
      contentType: 'image/png',
      size: 68,
      sha256: 'a'.repeat(64),
      createdAt: '2026-12-17T10:00:00.000Z',
      objectKey: 'tenants/x/businesses/y/files/z',
      tenantId: 'x',
      createdBy: 'u',
    });
    expect(Object.keys(view).sort()).toEqual([
      'contentType',
      'createdAt',
      'id',
      'name',
      'purpose',
      'sha256',
      'size',
    ]);
  });
});
