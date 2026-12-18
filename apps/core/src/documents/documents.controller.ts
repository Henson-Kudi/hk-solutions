import {
  CORE_DOCUMENTS_ROUTES,
  documentStyleView,
  documentType,
  seriesOverview,
  seriesView,
  setSeriesRequest,
  setStyleRequest,
  stylePreviewQuery,
  type DocumentStyleView,
  type SeriesOverview,
  type SeriesView,
  type SetSeriesRequest,
  type SetStyleRequest,
  type StylePreviewQuery,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';
import { fileResponse } from '../files/file-response';

/**
 * How the business's documents are numbered and how they look, over HTTP
 * (ADR 0111). Documents' use cases check each permission again; the routes
 * declare it so the token is checked first.
 */

const VIEW = 'documents:view';
const CONFIGURE = 'documents:configure';

const PREVIEW_TYPES = {
  invoice: 'sales.invoice',
  receipt: 'sales.receipt',
} as const;

@Controller()
export class DocumentsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_DOCUMENTS_ROUTES.series)
  @RequirePermission(VIEW)
  async series(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<SeriesOverview> {
    return seriesOverview.parse(
      await this.core.documents.settings.series(
        await inBusiness(this.core, user),
      ),
    );
  }

  @Put(CORE_DOCUMENTS_ROUTES.seriesOfType)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async setSeries(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('documentType', new ZodValidationPipe(documentType)) type: string,
    @Body(new ZodValidationPipe(setSeriesRequest)) body: SetSeriesRequest,
  ): Promise<SeriesView> {
    return seriesView.parse(
      await this.core.documents.numbering.setSeries({
        ...(await inBusiness(this.core, user)),
        documentType: type,
        branchId: body.branchId,
        format: body.format,
        resets: body.resets,
        version: body.version,
      }),
    );
  }

  @Get(CORE_DOCUMENTS_ROUTES.style)
  @RequirePermission(VIEW)
  async style(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<DocumentStyleView> {
    return documentStyleView.parse(
      await this.core.documents.layouts.getStyle(
        await inBusiness(this.core, user),
      ),
    );
  }

  @Put(CORE_DOCUMENTS_ROUTES.style)
  @RequirePermission(CONFIGURE)
  @Idempotent({ transactions: 'own' })
  async setStyle(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(setStyleRequest)) body: SetStyleRequest,
  ): Promise<DocumentStyleView> {
    return documentStyleView.parse(
      await this.core.documents.layouts.setStyle({
        ...(await inBusiness(this.core, user)),
        style: body.style,
        version: body.version,
      }),
    );
  }

  /** The bytes of the style's logo (ADR 0112): 404 when it has none. */
  @Get(CORE_DOCUMENTS_ROUTES.styleLogo)
  @RequirePermission(VIEW)
  async logo(
    @CurrentPrincipal() user: UserPrincipal,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return fileResponse(
      await this.core.files.logo(await inBusiness(this.core, user)),
      response,
    );
  }

  /** The bytes of the style's company stamp (ADR 0117): 404 when it has none. */
  @Get(CORE_DOCUMENTS_ROUTES.styleStamp)
  @RequirePermission(VIEW)
  async stamp(
    @CurrentPrincipal() user: UserPrincipal,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return fileResponse(
      await this.core.files.stamp(await inBusiness(this.core, user)),
      response,
    );
  }

  /**
   * The page is self-contained: its styles are inline and its only image a
   * data URL. The headers keep it so: nothing it might hold runs, and the
   * browser does not guess another type.
   */
  @Get(CORE_DOCUMENTS_ROUTES.stylePreview)
  @RequirePermission(VIEW)
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
  )
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  async preview(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(stylePreviewQuery)) query: StylePreviewQuery,
  ): Promise<StreamableFile> {
    const input = {
      ...(await inBusiness(this.core, user)),
      documentType: PREVIEW_TYPES[query.type],
      locale: query.locale,
      branchId: query.branchId ?? null,
    };
    if (query.format === 'pdf') {
      const pdf = await this.core.documents.settings.previewPdf(input);
      return new StreamableFile(pdf, {
        type: 'application/pdf',
        disposition: `inline; filename="sample-${query.type}.pdf"`,
      });
    }
    const page = await this.core.documents.settings.previewPage(input);
    return new StreamableFile(Buffer.from(page.html, 'utf8'), {
      type: 'text/html; charset=utf-8',
    });
  }
}
