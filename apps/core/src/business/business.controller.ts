import {
  CORE_BUSINESS_ROUTES,
  CORE_COUNTRY_ROUTES,
  businessView,
  changeBusinessDetailsRequest,
  changeLegalDetailsRequest,
  detailsView,
  homeFocusRequest,
  myAccess,
  updateBusinessRequest,
  type BusinessView,
  type ChangeBusinessDetailsRequest,
  type ChangeLegalDetailsRequest,
  type Countries,
  type DetailsView,
  type HomeFocusRequest,
  type MyAccess,
  type UpdateBusinessRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  CurrentStepUp,
  RequirePermission,
  RequirePerson,
  RequireStepUp,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import {
  Idempotent,
  IdempotencyExempt,
  ZodValidationPipe,
} from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Patch,
  Put,
} from '@nestjs/common';
import { CORE } from '../app/tokens';
import { inBusiness } from './in-business';

/**
 * A business itself (@hk/contracts/core-api, ADR 0024, ADR 0099).
 *
 * A change answers nothing: answers are kept with their key, and the
 * business holds ID numbers.
 */
@Controller()
export class BusinessController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /** Every member may see it, so it names no permission. */
  @Get(CORE_BUSINESS_ROUTES.business)
  async view(@CurrentPrincipal() user: UserPrincipal): Promise<BusinessView> {
    const { business, hiddenFields, registrationMissing } =
      await this.core.businesses.viewBusiness(
        await inBusiness(this.core, user),
      );
    return businessView.parse({
      ...business,
      hiddenFields,
      registrationMissing,
    });
  }

  /**
   * What the person may do here, from their membership as it stands, not
   * from the token, which may be a minute old (ADR 0135). Every member.
   */
  @Get(CORE_BUSINESS_ROUTES.access)
  async access(@CurrentPrincipal() user: UserPrincipal): Promise<MyAccess> {
    const access = await this.core.access.authorize({
      userId: user.userId,
      businessId: user.businessId,
    });
    const homeFocus = await this.core.access.homeFocus({
      userId: user.userId,
      businessId: user.businessId,
    });
    return myAccess.parse({
      businessId: access.businessId,
      isOwner: access.isOwner,
      roleKey: access.roleKey,
      permissions: access.permissions,
      branchIds: access.branchIds,
      homeFocus,
    });
  }

  /**
   * The person's own, so it names no permission (ADR 0140). Saying the same
   * thing twice leaves it as it is, so a repeat needs no key.
   */
  @Put(CORE_BUSINESS_ROUTES.homeFocus)
  @HttpCode(204)
  @IdempotencyExempt(
    'it sets a value: the same request again leaves it as it is',
  )
  async chooseHomeFocus(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(homeFocusRequest)) input: HomeFocusRequest,
  ): Promise<void> {
    await this.core.access.chooseHomeFocus({
      userId: user.userId,
      businessId: user.businessId,
      focus: input.focus,
    });
  }

  @Patch(CORE_BUSINESS_ROUTES.business)
  @HttpCode(204)
  @RequirePermission('business:update')
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(updateBusinessRequest))
    changes: UpdateBusinessRequest,
  ): Promise<void> {
    await this.core.businesses.updateBusiness({
      ...(await inBusiness(this.core, user)),
      changes,
    });
  }

  @Patch(CORE_BUSINESS_ROUTES.legalDetails)
  @HttpCode(204)
  @RequirePermission('business:update')
  @RequireStepUp('core.business.change_legal_details')
  @Idempotent({ transactions: 'own' })
  async changeLegalDetails(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
    @Body(new ZodValidationPipe(changeLegalDetailsRequest))
    changes: ChangeLegalDetailsRequest,
  ): Promise<void> {
    await this.core.businesses.updateBusiness({
      ...(await inBusiness(this.core, user)),
      changes,
      stepUpId,
    });
  }

  /**
   * How to reach the business (ADR 0115). Every member may see it: it is
   * what the business prints for its customers.
   */
  @Get(CORE_BUSINESS_ROUTES.details)
  async details(@CurrentPrincipal() user: UserPrincipal): Promise<DetailsView> {
    return detailsView.parse(
      await this.core.details.viewDetails(await inBusiness(this.core, user)),
    );
  }

  @Patch(CORE_BUSINESS_ROUTES.details)
  @HttpCode(200)
  @RequirePermission('business:update')
  @Idempotent({ transactions: 'own' })
  async changeDetails(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(changeBusinessDetailsRequest))
    changes: ChangeBusinessDetailsRequest,
  ): Promise<DetailsView> {
    return detailsView.parse(
      await this.core.details.changeBusinessDetails({
        ...(await inBusiness(this.core, user)),
        changes,
      }),
    );
  }
}

/** What each country asks of a business: needed before there is one. */
@Controller()
@RequirePerson()
export class CountriesController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_COUNTRY_ROUTES.countries)
  list(): Countries {
    return { countries: this.core.countries } as Countries;
  }
}
