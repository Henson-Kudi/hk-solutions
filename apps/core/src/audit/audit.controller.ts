import {
  CORE_AUDIT_ROUTES,
  auditEventPage,
  auditEventsQuery,
  type AuditEventPage,
  type AuditEventsQuery,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePermission,
  RequirePerson,
  type PersonPrincipal,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { ZodValidationPipe } from '@hk/platform/nest';
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * A business's audit trail (@hk/contracts/core-api, ADR 0108). Nothing here
 * writes.
 *
 * The permission is checked here from the token, and again by the use case
 * from the membership as it stands.
 */
@Controller()
export class AuditController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_AUDIT_ROUTES.businessEvents)
  @RequirePermission('audit:view')
  async businessEvents(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(auditEventsQuery)) query: AuditEventsQuery,
  ): Promise<AuditEventPage> {
    return auditEventPage.parse(
      await this.core.audit.listBusiness({
        ...(await inBusiness(this.core, user)),
        ...query,
      }),
    );
  }
}

/**
 * The signed-in person's own trail (ADR 0023, ADR 0108): what happened to
 * their account outside any business. Theirs only: the token names them.
 */
@Controller()
@RequirePerson()
export class MyAuditController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_AUDIT_ROUTES.myEvents)
  async myEvents(
    @CurrentPrincipal() person: PersonPrincipal,
    @Query(new ZodValidationPipe(auditEventsQuery)) query: AuditEventsQuery,
  ): Promise<AuditEventPage> {
    return auditEventPage.parse(
      await this.core.audit.listMine({ userId: person.userId, ...query }),
    );
  }
}
