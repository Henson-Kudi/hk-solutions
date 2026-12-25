import {
  ADMIN_GATEWAY_SCOPES,
  CORE_ADMIN_GATEWAY_ROUTES,
  authenticateStaffRequest,
  type AuthenticateStaffRequest,
  type AuthenticatedStaff,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { RequireScope } from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { CORE } from '../app/tokens';

/**
 * What the admin gateway asks core for each request of HK's staff it lets
 * through (ADR 0121). Only the admin gateway's service token carries this
 * scope: the merchant gateway, a person and every other service are
 * refused.
 *
 * A POST, because it carries an access token, which must not be in a URL,
 * where it would be logged.
 */
@Controller()
export class AdminGatewayController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Whose staff session is this, and what may they do now? */
  @Post(CORE_ADMIN_GATEWAY_ROUTES.authenticateStaff)
  @HttpCode(200)
  @RequireScope(ADMIN_GATEWAY_SCOPES.authenticateStaff)
  @IdempotencyExempt('it only reads: nothing is changed, so a repeat is safe')
  async authenticate(
    @Body(new ZodValidationPipe(authenticateStaffRequest))
    input: AuthenticateStaffRequest,
  ): Promise<AuthenticatedStaff> {
    const staff = await this.core.staff.authenticate(input);
    return {
      staffId: staff.staffId,
      sessionId: staff.sessionId,
      permissions: [...staff.permissions],
    };
  }
}
