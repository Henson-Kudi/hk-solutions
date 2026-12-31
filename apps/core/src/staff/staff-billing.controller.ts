import {
  CORE_STAFF_BILLING_ROUTES,
  claimView,
  entitlementPolicyView,
  publishedPriceBook,
  staffGrantRequest,
  staffPriceMoveRequest,
  staffPublishPriceBookRequest,
  staffSetPolicyRequest,
  staffSetTaxStandingRequest,
  taxStandingView,
  type BillingChangeView,
  type ClaimList,
  type ClaimView,
  type EntitlementPolicyView,
  type PublishedPriceBook,
  type StaffGrantRequest,
  type StaffPriceMoveRequest,
  type StaffPublishPriceBookRequest,
  type StaffSetPolicyRequest,
  type StaffSetTaxStandingRequest,
  type TaxStandingList,
  type TaxStandingView,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  BILLING_STAFF_PERMISSIONS,
  TAX_STANDING_PERMISSIONS,
} from '@hk/core/billing/application';
import type { TaxStanding } from '@hk/core/billing/domain';
import {
  STAFF_PERMISSIONS as ENTITLEMENT_STAFF_PERMISSIONS,
  type StaffActor,
  type StoredPolicy,
} from '@hk/core/entitlements/application';
import type { Claim } from '@hk/core/entitlements/domain';
import {
  CurrentPrincipal,
  RequireStaff,
  type StaffPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { changeOf } from '../billing/billing.controller';

const VIEW = ENTITLEMENT_STAFF_PERMISSIONS.viewClaims;
const GRANT = ENTITLEMENT_STAFF_PERMISSIONS.grant;
const POLICY = ENTITLEMENT_STAFF_PERMISSIONS.setPolicy;
const PRICE_BOOKS = BILLING_STAFF_PERMISSIONS.priceBooks;
const TAX = TAX_STANDING_PERMISSIONS.manage;

const idParam = new ZodValidationPipe(z.uuid());
/** A country as the packs name it: "CM", "AE". */
const countryParam = new ZodValidationPipe(z.string().regex(/^[A-Z]{2}$/));

const standingOf = (standing: TaxStanding): TaxStandingView =>
  taxStandingView.parse(standing);

const actorOf = (staff: StaffPrincipal): StaffActor => ({
  staffId: staff.staffId,
  permissions: staff.permissions,
});

/** The business in the path, as the tenant context was entered (lower case). */
const scopeOf = (tenantId: string, businessId: string) => ({
  tenantId: tenantId.toLowerCase(),
  businessId: businessId.toLowerCase(),
});

const claimOf = (claim: Claim): ClaimView => claimView.parse(claim);

const policyOf = (stored: StoredPolicy): EntitlementPolicyView =>
  entitlementPolicyView.parse({ ...stored.policy, version: stored.version });

/**
 * What HK's staff do to a business's entitlements and prices, and to HK's
 * own price books and policy (@hk/contracts/core-api, ADR 0120, ADR 0125).
 * Each route names the permission it needs, from the staff token; the use
 * case checks it again.
 *
 * The claims and grants of a business run in its tenant context, entered
 * before anything else (staffBusinessContext): one transaction holds the
 * change, its Idempotency-Key and both audit entries. A move to new prices
 * keeps its own transactions: billing reads the books and the policy in
 * system ones first, and a move made again changes nothing.
 */
@Controller()
export class StaffBillingController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /**
   * The business in the path, once tenancy has found it under that tenant:
   * nothing is written for a business that is not there (404).
   */
  private async business(tenantId: string, businessId: string) {
    const scope = scopeOf(tenantId, businessId);
    await this.core.businessOnRecord(scope);
    return scope;
  }

  @Get(CORE_STAFF_BILLING_ROUTES.claims)
  @RequireStaff(VIEW)
  async claims(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('tenantId', idParam) tenantId: string,
    @Param('businessId', idParam) businessId: string,
  ): Promise<ClaimList> {
    const claims = await this.core.entitlements.listClaims({
      staff: actorOf(staff),
      scope: await this.business(tenantId, businessId),
    });
    return { claims: claims.map(claimOf) };
  }

  @Post(CORE_STAFF_BILLING_ROUTES.grants)
  @RequireStaff(GRANT)
  @Idempotent()
  @HttpCode(201)
  async grant(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('tenantId', idParam) tenantId: string,
    @Param('businessId', idParam) businessId: string,
    @Body(new ZodValidationPipe(staffGrantRequest)) body: StaffGrantRequest,
  ): Promise<ClaimView> {
    return claimOf(
      await this.core.entitlements.grant({
        staff: actorOf(staff),
        scope: await this.business(tenantId, businessId),
        ...body,
      }),
    );
  }

  @Delete(CORE_STAFF_BILLING_ROUTES.grant)
  @RequireStaff(GRANT)
  @Idempotent()
  async revokeGrant(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('tenantId', idParam) tenantId: string,
    @Param('businessId', idParam) businessId: string,
    @Param('claimId', idParam) claimId: string,
  ): Promise<ClaimView> {
    return claimOf(
      await this.core.entitlements.revokeGrant({
        staff: actorOf(staff),
        scope: await this.business(tenantId, businessId),
        claimId,
      }),
    );
  }

  @Post(CORE_STAFF_BILLING_ROUTES.priceMoves)
  @RequireStaff(PRICE_BOOKS)
  @Idempotent({ transactions: 'own' })
  async movePrices(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('tenantId', idParam) tenantId: string,
    @Param('businessId', idParam) businessId: string,
    @Body(new ZodValidationPipe(staffPriceMoveRequest))
    body: StaffPriceMoveRequest,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.movePrices({
        staff: actorOf(staff),
        scope: await this.business(tenantId, businessId),
        ...body,
      }),
    );
  }

  @Post(CORE_STAFF_BILLING_ROUTES.priceBooks)
  @RequireStaff(PRICE_BOOKS)
  @Idempotent()
  @HttpCode(201)
  async publishPriceBook(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Body(new ZodValidationPipe(staffPublishPriceBookRequest))
    book: StaffPublishPriceBookRequest,
  ): Promise<PublishedPriceBook> {
    const published = await this.core.billing.publishPriceBook({
      staff: actorOf(staff),
      book,
    });
    return publishedPriceBook.parse(published);
  }

  @Get(CORE_STAFF_BILLING_ROUTES.policy)
  @RequireStaff(VIEW)
  async policy(): Promise<EntitlementPolicyView> {
    return policyOf(await this.core.entitlements.getPolicy());
  }

  @Put(CORE_STAFF_BILLING_ROUTES.policy)
  @RequireStaff(POLICY)
  @Idempotent()
  async setPolicy(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Body(new ZodValidationPipe(staffSetPolicyRequest))
    body: StaffSetPolicyRequest,
  ): Promise<EntitlementPolicyView> {
    return policyOf(
      await this.core.entitlements.setPolicy({
        staff: actorOf(staff),
        ...body,
      }),
    );
  }

  @Get(CORE_STAFF_BILLING_ROUTES.taxStandings)
  @RequireStaff(TAX)
  async taxStandings(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('country', countryParam) country: string,
  ): Promise<TaxStandingList> {
    const standings = await this.core.taxStandings.taxStandingsOf({
      staff: actorOf(staff),
      country,
    });
    return { standings: standings.map(standingOf) };
  }

  /** HK's own, in no business: one system transaction (ADR 0127). */
  @Post(CORE_STAFF_BILLING_ROUTES.taxStandings)
  @RequireStaff(TAX)
  @Idempotent()
  @HttpCode(201)
  async setTaxStanding(
    @CurrentPrincipal() staff: StaffPrincipal,
    @Param('country', countryParam) country: string,
    @Body(new ZodValidationPipe(staffSetTaxStandingRequest))
    body: StaffSetTaxStandingRequest,
  ): Promise<TaxStandingView> {
    return standingOf(
      await this.core.taxStandings.setTaxStanding({
        staff: actorOf(staff),
        country,
        ...body,
      }),
    );
  }
}
