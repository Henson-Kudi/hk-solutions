import {
  CORE_STAFF_REGISTRATION_ROUTES,
  sharedRegistrationList,
  type SharedRegistrationList,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { REGISTRATION_REVIEW_PERMISSION } from '@hk/core/tenancy/application';
import {
  CurrentPrincipal,
  RequireStaff,
  type StaffPrincipal,
} from '@hk/platform/internal-auth';
import { Controller, Get, Inject } from '@nestjs/common';
import { CORE } from '../app/tokens';

/**
 * HK's staff review of ID numbers held in several accounts (ADR 0141).
 * Only through the admin gateway, with `platform:registrations.review`,
 * which the use case checks again. It names fields and businesses, never a
 * number.
 */
@Controller()
export class StaffRegistrationsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_STAFF_REGISTRATION_ROUTES.shared)
  @RequireStaff(REGISTRATION_REVIEW_PERMISSION)
  async shared(
    @CurrentPrincipal() staff: StaffPrincipal,
  ): Promise<SharedRegistrationList> {
    return sharedRegistrationList.parse({
      shared: await this.core.registrationReview.sharedRegistrations({
        staff: { staffId: staff.staffId, permissions: staff.permissions },
      }),
    });
  }
}
