import type { OpenedFile } from '@hk/core/files/application';
import type { FileRecord } from '@hk/core/files/domain';
import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { Readable } from 'node:stream';

/**
 * A stored file as an HTTP answer (ADR 0112). The bytes are streamed, never
 * held whole. The headers keep a file from being anything but itself: the
 * browser does not guess another type, nothing in it runs, and no cache
 * keeps it. An image is shown where it is opened; anything else is saved.
 */
export const fileResponse = (
  opened: OpenedFile,
  response: Response,
): StreamableFile => {
  const { record } = opened;
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  response.setHeader('Cache-Control', 'private, no-store');
  return new StreamableFile(Readable.from(opened.body), {
    type: record.contentType,
    disposition: contentDisposition(record),
    ...(record.size === null ? {} : { length: record.size }),
  });
};

/**
 * `inline` for an image, `attachment` otherwise, with the file's name: in
 * plain ASCII for old clients, and in full as UTF-8 (RFC 6266). The name
 * was made safe when the file was stored: no quote, slash or control
 * character is in it.
 */
export const contentDisposition = (
  record: Pick<FileRecord, 'name' | 'contentType'>,
): string => {
  const kind = record.contentType.startsWith('image/')
    ? 'inline'
    : 'attachment';
  const ascii = record.name
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/[%\\"]/g, '_');
  const utf8 = encodeURIComponent(record.name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
};
