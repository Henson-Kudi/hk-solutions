import {
  CORE_GATEWAY_ROUTES,
  GATEWAY_SCOPES,
  admissionRequest,
  authenticateSessionRequest,
  type Admission,
  type AdmissionRequest,
  type AuthenticateSessionRequest,
  type AuthenticatedSession,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { strongFactorRequired } from '@hk/core/identity/application';
import { RequireScope } from '@hk/platform/internal-auth';
import { IdempotencyExempt, ZodValidationPipe } from '@hk/platform/nest';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { CORE } from '../app/tokens';

const READS_ONLY = 'it only reads: nothing is changed, so a repeat is safe';

/**
 * What the gateway asks core for each request it lets through
 * (@hk/contracts/core-api, ADR 0067). Only the gateway's service token
 * carries these scopes: no person and no other service can call them.
 *
 * They are POSTs because they carry a person's access token, which must
 * not be in a URL, where it would be logged.
 */
@Controller()
export class GatewayController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Whose session is this? */
  @Post(CORE_GATEWAY_ROUTES.authenticateSession)
  @HttpCode(200)
  @RequireScope(GATEWAY_SCOPES.authenticateSession)
  @IdempotencyExempt(READS_ONLY)
  authenticate(
    @Body(new ZodValidationPipe(authenticateSessionRequest))
    input: AuthenticateSessionRequest,
  ): Promise<AuthenticatedSession> {
    return this.core.sessions.authenticate(input);
  }

  /**
   * May this request go through? The five questions are asked in order,
   * each by the service that owns the answer, and the first refusal is
   * the answer.
   */
  @Post(CORE_GATEWAY_ROUTES.admit)
  @HttpCode(200)
  @RequireScope(GATEWAY_SCOPES.admit)
  @IdempotencyExempt(READS_ONLY)
  async admit(
    @Body(new ZodValidationPipe(admissionRequest)) input: AdmissionRequest,
  ): Promise<Admission> {
    const { sessions, access, businesses, locations, entitlements } = this.core;

    // 1. Identity: is the session live, and whose is it?
    const session = await sessions.authenticate({
      accessToken: input.accessToken,
    });
    //    And may it do more than set up a passkey or the authenticator
    //    (ADR 0094)? Said before anything about the business.
    if (session.setupOnly) throw strongFactorRequired();
    // 2. Identity: is the person a member, and may they work in this branch?
    const allowed = await access.authorize({
      userId: session.userId,
      businessId: input.businessId,
      branchId: input.branchId ?? null,
    });
    const scope = {
      tenantId: allowed.tenantId,
      businessId: allowed.businessId,
    };
    const actor = {
      userId: allowed.userId,
      isOwner: allowed.isOwner,
      permissions: allowed.permissions,
      branchIds: allowed.branchIds,
    };
    // 3. Tenancy: is the business open to them now?
    await businesses.openBusiness({ scope, actor });
    // 4. Tenancy: is the branch the request names an open branch of it?
    if (allowed.branchId !== null) {
      await locations.openBranch({ scope, actor, branchId: allowed.branchId });
    }
    // 5. Entitlements: does the business have the product?
    await entitlements.assertAccess({
      scope,
      product: input.product,
      mode: input.mode,
    });

    return {
      userId: allowed.userId,
      sessionId: session.sessionId,
      tenantId: allowed.tenantId,
      businessId: allowed.businessId,
      branchId: allowed.branchId,
      isOwner: allowed.isOwner,
      permissions: [...allowed.permissions],
      accessExpiresAt: session.accessExpiresAt,
    };
  }
}
