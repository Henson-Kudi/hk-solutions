import {
  CORE_BILLING_ROUTES,
  billingAccountView,
  chargeView,
  entitlementView,
  quoteQuery,
  quoteView,
  type BillingAccountView,
  type ChargeView,
  type EntitlementList,
  type QuoteQuery,
  type QuoteView,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { StoredCharge } from '@hk/core/billing/application';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { ZodValidationPipe } from '@hk/platform/nest';
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/** A charge as issued: its terms never change. */
const chargeOf = ({ charge, terms }: StoredCharge): ChargeView =>
  chargeView.parse({
    ...charge,
    products: terms.products,
    cycle: terms.cycle,
    quote: terms.quote,
  });

/**
 * What a business has and what it pays (@hk/contracts/core-api, ADR 0101).
 * Only reading. Nothing here says that a charge was paid: that is
 * core/payments' to tell billing, never a person's.
 */
@Controller()
export class BillingController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /**
   * Every member works in the products, so it names no permission: an app
   * says why a product is read-only to whoever meets it.
   */
  @Get(CORE_BILLING_ROUTES.entitlements)
  async entitlements(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<EntitlementList> {
    const { scope } = await inBusiness(this.core, user);
    const entitlements = await this.core.entitlements.entitlements({ scope });
    return {
      entitlements: entitlements.map((each) => entitlementView.parse(each)),
    };
  }

  @Get(CORE_BILLING_ROUTES.account)
  @RequirePermission('billing:view')
  async account(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<BillingAccountView> {
    const account = await this.core.charging.getAccount(
      await inBusiness(this.core, user),
    );
    const held = account.subscription;
    return billingAccountView.parse({
      subscription: held && {
        ...held.subscription,
        trialEndsAt: held.trialEndsAt,
        atRenewal: {
          removeProducts: held.subscription.pending.removeProducts,
          cycle: held.subscription.pending.cycle,
          newPricesFrom: held.subscription.pending.priceBook?.from ?? null,
        },
      },
      openCharge: account.openCharge && chargeOf(account.openCharge),
      openAddition: account.openAddition && chargeOf(account.openAddition),
      credit: account.credit,
      charges: account.charges.map(chargeOf),
      creditEntries: account.creditEntries,
    });
  }

  /** On the prices the business is on, with what it uses now. */
  @Get(CORE_BILLING_ROUTES.quote)
  @RequirePermission('billing:view')
  async quote(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(quoteQuery)) query: QuoteQuery,
  ): Promise<QuoteView> {
    return quoteView.parse(
      await this.core.billing.quote({
        ...(await inBusiness(this.core, user)),
        products: query.products,
        cycle: query.cycle,
      }),
    );
  }
}
