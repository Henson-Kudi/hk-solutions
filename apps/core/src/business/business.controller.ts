import {
  CORE_BUSINESS_ROUTES,
  CORE_COUNTRY_ROUTES,
  businessView,
  changeLegalDetailsRequest,
  updateBusinessRequest,
  type BusinessView,
  type ChangeLegalDetailsRequest,
  type Countries,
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
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import { Body, Controller, Get, HttpCode, Inject, Patch } from '@nestjs/common';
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
    const { business, hiddenFields } = await this.core.businesses.viewBusiness(
      await inBusiness(this.core, user),
    );
    return businessView.parse({ ...business, hiddenFields });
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
