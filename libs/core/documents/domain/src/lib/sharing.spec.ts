import { isDomainError } from '@hk/platform/universal';
import { DOCUMENT_ERRORS } from './errors';
import {
  isActive,
  parseShareToken,
  shareUrlOf,
  type ShareLink,
} from './sharing';

const TOKEN = `hkd_${'aZ09-_'.repeat(7)}x`;

describe('a link’s token', () => {
  it('is hkd_ and 43 URL-safe base64 characters', () => {
    expect(TOKEN).toHaveLength(47);
    expect(parseShareToken(TOKEN)).toEqual({ ok: true, value: TOKEN });
  });

  it('is otherwise not found, whatever it is, so the answer says nothing', () => {
    for (const value of [
      `${TOKEN}x`,
      TOKEN.slice(0, -1),
      TOKEN.replace('hkd_', 'hki_'),
      `${TOKEN.slice(0, -1)}=`,
      `${TOKEN.slice(0, -1)}+`,
      '',
      null,
      7,
    ]) {
      const parsed = parseShareToken(value);
      expect([
        value,
        !parsed.ok && isDomainError(parsed.error) && parsed.error.code,
      ]).toEqual([value, DOCUMENT_ERRORS.SHARE_NOT_FOUND]);
    }
  });
});

describe('a link’s address', () => {
  it('is the public address, /d/ and the token, with no double slash', () => {
    expect(shareUrlOf('https://app.example', TOKEN)).toBe(
      `https://app.example/d/${TOKEN}`,
    );
    expect(shareUrlOf('https://app.example//', TOKEN)).toBe(
      `https://app.example/d/${TOKEN}`,
    );
  });
});

describe('a link', () => {
  it('opens until it is revoked', () => {
    const link: ShareLink = {
      id: 'l1',
      documentType: 'sales.invoice',
      documentId: 'd1',
      createdBy: null,
      createdAt: '2026-03-15T09:00:00.000Z',
      revokedAt: null,
      revokedBy: null,
      opens: 0,
      lastOpenedAt: null,
    };
    expect(isActive(link)).toBe(true);
    expect(isActive({ ...link, revokedAt: '2026-03-16T09:00:00.000Z' })).toBe(
      false,
    );
  });
});
