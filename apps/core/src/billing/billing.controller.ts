import {
  CORE_BILLING_ROUTES,
  billingAccountView,
  billingChangeView,
  changeProductsRequest,
  chargeView,
  entitlementView,
  offerView,
  quoteQuery,
  quoteView,
  subscriptionView,
  switchCycleRequest,
  type BillingAccountView,
  type BillingChangeView,
  type ChangeProductsRequest,
  type ChargeView,
  type EntitlementList,
  type OfferView,
  type QuoteQuery,
  type QuoteView,
  type SubscriptionView,
  type SwitchCycleRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type {
  StoredCharge,
  StoredSubscription,
  SubscriptionChange,
} from '@hk/core/billing/application';
import {
  CurrentPrincipal,
  CurrentStepUp,
  RequirePermission,
  RequireStepUp,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Query,
} from '@nestjs/common';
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

const subscriptionOf = (held: StoredSubscription): SubscriptionView =>
  subscriptionView.parse({
    ...held.subscription,
    trialEndsAt: held.trialEndsAt,
    atRenewal: {
      removeProducts: held.subscription.pending.removeProducts,
      cycle: held.subscription.pending.cycle,
      newPricesFrom: held.subscription.pending.priceBook?.from ?? null,
    },
  });

/** What a change did: also what HK's staff see when they move a business's prices. */
export const changeOf = (change: SubscriptionChange): BillingChangeView =>
  billingChangeView.parse({
    subscription: subscriptionOf(change.subscription),
    addition: change.addition && chargeOf(change.addition),
    periodCharge: change.periodCharge && chargeOf(change.periodCharge),
  });

/**
 * What a business has and what it pays (@hk/contracts/core-api, ADR 0101,
 * ADR 0103). Every permission is checked here from the token, and again by
 * the use case from the membership as it stands. Nothing here says that a charge was paid: that is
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
      subscription: held && subscriptionOf(held),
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

  /** What it may choose, from the prices it would be quoted (ADR 0144). */
  @Get(CORE_BILLING_ROUTES.offer)
  @RequirePermission('billing:view')
  async offer(@CurrentPrincipal() user: UserPrincipal): Promise<OfferView> {
    return offerView.parse(
      await this.core.billing.offer(await inBusiness(this.core, user)),
    );
  }

  /** The charge for the next period: the one open already, or a new one. */
  @Post(CORE_BILLING_ROUTES.charges)
  @HttpCode(200)
  @RequirePermission('billing:manage')
  @Idempotent({ transactions: 'own' })
  async charge(@CurrentPrincipal() user: UserPrincipal): Promise<ChargeView> {
    return chargeOf(
      await this.core.charging.issuePeriodCharge(
        await inBusiness(this.core, user),
      ),
    );
  }

  @Post(CORE_BILLING_ROUTES.addProducts)
  @HttpCode(200)
  @RequirePermission('billing:manage')
  @Idempotent({ transactions: 'own' })
  async addProducts(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(changeProductsRequest))
    body: ChangeProductsRequest,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.addProducts({
        ...(await inBusiness(this.core, user)),
        products: body.products,
      }),
    );
  }

  @Post(CORE_BILLING_ROUTES.removeProducts)
  @HttpCode(200)
  @RequirePermission('billing:manage')
  @Idempotent({ transactions: 'own' })
  async removeProducts(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(changeProductsRequest))
    body: ChangeProductsRequest,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.removeProducts({
        ...(await inBusiness(this.core, user)),
        products: body.products,
      }),
    );
  }

  @Put(CORE_BILLING_ROUTES.cycle)
  @RequirePermission('billing:manage')
  @Idempotent({ transactions: 'own' })
  async switchCycle(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(switchCycleRequest)) body: SwitchCycleRequest,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.switchCycle({
        ...(await inBusiness(this.core, user)),
        cycle: body.cycle,
      }),
    );
  }

  @Post(CORE_BILLING_ROUTES.cancel)
  @HttpCode(200)
  @RequirePermission('billing:manage')
  @RequireStepUp('core.billing.cancel_subscription')
  @Idempotent({ transactions: 'own' })
  async cancel(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.cancelSubscription({
        ...(await inBusiness(this.core, user)),
        stepUpId,
      }),
    );
  }

  @Post(CORE_BILLING_ROUTES.resume)
  @HttpCode(200)
  @RequirePermission('billing:manage')
  @Idempotent({ transactions: 'own' })
  async resume(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<BillingChangeView> {
    return changeOf(
      await this.core.subscriptionChanges.resumeSubscription(
        await inBusiness(this.core, user),
      ),
    );
  }
}
