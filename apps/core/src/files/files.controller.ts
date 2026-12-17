import {
  CORE_FILES_ROUTES,
  fileView,
  uploadQuery,
  type FileView,
  type UploadQuery,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { FileRecord } from '@hk/core/files/domain';
import {
  CurrentPrincipal,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * Files over HTTP (ADR 0112). The bytes of an upload are the request body,
 * streamed to the object store as they arrive. No route here reads a
 * file's bytes: each is read through what owns it.
 */

/** The type the uploader claims, without its parameters ("; charset=…"). */
const declaredTypeOf = (request: Request): string =>
  (request.headers['content-type'] ?? '').split(';')[0]?.trim() ?? '';

const viewOf = (record: FileRecord): FileView =>
  fileView.parse({
    ...record,
    size: record.size ?? 0,
    sha256: record.sha256 ?? '',
  });

@Controller()
export class FilesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Any member of the business: what they may do with it is the owner's to say. */
  @Post(CORE_FILES_ROUTES.files)
  @HttpCode(201)
  @IdempotencyExempt(
    'the request fingerprint cannot see streamed bytes: a retry stores another copy, and the app keeps the id it was answered (ADR 0112)',
  )
  async upload(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(uploadQuery)) query: UploadQuery,
    @Req() request: Request,
  ): Promise<FileView> {
    return viewOf(
      await this.core.files.upload({
        ...(await inBusiness(this.core, user)),
        purpose: query.purpose,
        name: query.name ?? 'file',
        declaredType: declaredTypeOf(request),
        body: request,
      }),
    );
  }

  @Get(CORE_FILES_ROUTES.file)
  async describe(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('fileId', new ZodValidationPipe(z.uuid())) fileId: string,
  ): Promise<FileView> {
    return viewOf(
      await this.core.files.describe({
        ...(await inBusiness(this.core, user)),
        fileId,
      }),
    );
  }
}
