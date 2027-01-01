import type { Core } from '@hk/core/assembly';
import type { Idempotency } from '@hk/platform/idempotency';
import { CORE_STEP_UP_ACTIONS } from '@hk/contracts/core-api';
import {
  InternalAuthGuard,
  Public,
  checkStepUpRoutes,
  type StepUpChecking,
  type TokenVerifier,
} from '@hk/platform/internal-auth';
import type { Logger } from '@hk/platform/logger';
import {
  HealthController,
  IDEMPOTENCY,
  IdempotencyInterceptor,
  LoggerModule,
  MetricsController,
  ObservabilityModule,
  type ControllerClass,
} from '@hk/platform/nest';
import type { HealthRegistry, Metrics } from '@hk/platform/observability';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AdminGatewayController } from '../gateway/admin-gateway.controller';
import { StaffAuthController } from '../staff/staff-auth.controller';
import { StaffBillingController } from '../staff/staff-billing.controller';
import { StaffRegistrationsController } from '../staff/staff-registrations.controller';
import { StaffController } from '../staff/staff.controller';
import { GatewayController } from '../gateway/gateway.controller';
import { AuthController } from '../identity/auth.controller';
import { InvitesController } from '../identity/invites.controller';
import { MeController } from '../identity/me.controller';
import { MembersController } from '../identity/members.controller';
import { RolesController } from '../identity/roles.controller';
import { AccountsController } from '../ledger/accounts.controller';
import { LedgerController } from '../ledger/ledger.controller';
import { ReportsController } from '../ledger/reports.controller';
import { AuditController, MyAuditController } from '../audit/audit.controller';
import {
  CatalogAttributesController,
  CatalogBrandsController,
  CatalogCategoriesController,
  CatalogUnitsController,
} from '../catalog/catalog.controller';
import {
  CatalogItemsController,
  CatalogVariantsController,
} from '../catalog/items.controller';
import { DocumentsController } from '../documents/documents.controller';
import { FilesController } from '../files/files.controller';
import { ContactsController } from '../contacts/contacts.controller';
import { BillingController } from '../billing/billing.controller';
import {
  BusinessController,
  CountriesController,
} from '../business/business.controller';
import {
  BranchesController,
  WarehousesController,
} from '../business/locations.controller';
import { OnboardingController } from '../onboarding/onboarding.controller';
import { RefusalStatusInterceptor } from './refusal-status';
import { CORE, SHUTDOWN } from './tokens';

export { CORE, SHUTDOWN } from './tokens';

/**
 * Everything the app is made of, built outside Nest: in main.ts for the
 * server, by hand in a test.
 */
export interface CoreAppParts {
  logger: Logger;
  health: HealthRegistry;
  metrics: Metrics;
  /** Decides whose tokens are accepted. */
  verifier: TokenVerifier;
  /** Checks the step-up token of a route that needs one (ADR 0086). */
  stepUp: StepUpChecking;
  idempotency: Idempotency;
  core: Core;
  /** Closes what the parts hold open: the database. */
  close: () => Promise<void>;
}

/**
 * Every controller of core. The app is given this list and no other, and
 * the route-coverage test reads the same one, so a controller cannot be
 * served without being checked.
 */
export const CORE_CONTROLLERS: ControllerClass[] = [
  GatewayController,
  AdminGatewayController,
  StaffAuthController,
  StaffController,
  StaffBillingController,
  StaffRegistrationsController,
  AuthController,
  MeController,
  InvitesController,
  MembersController,
  RolesController,
  OnboardingController,
  BusinessController,
  CountriesController,
  BranchesController,
  WarehousesController,
  BillingController,
  AccountsController,
  LedgerController,
  ReportsController,
  ContactsController,
  CatalogUnitsController,
  CatalogCategoriesController,
  CatalogBrandsController,
  CatalogAttributesController,
  CatalogItemsController,
  CatalogVariantsController,
  DocumentsController,
  FilesController,
  AuditController,
  MyAuditController,
];

// The cluster's probes and the metrics scraper carry no token. These two are
// the only routes of core anyone can call without one: the gateway does not
// route them (ADR 0003).
Public()(HealthController);
Public()(MetricsController);

/**
 * The frame of core's server. It adds no logic: it hands requests to the
 * services @hk/core/assembly made.
 *
 * Installed for every route:
 * - InternalAuthGuard: no valid token, no entry, unless the route is public;
 * - IdempotencyInterceptor: a write runs at most once per Idempotency-Key,
 *   or says why it needs no key;
 * - RefusalStatusInterceptor: a dead session is a 401 and a product the
 *   business does not have is a 402.
 */
@Module({})
export class CoreAppModule {
  static register(parts: CoreAppParts): DynamicModule {
    // A route that needs a step-up and the registered actions must agree,
    // or core does not start: the mistake is found here, not in use.
    checkStepUpRoutes({
      service: 'core',
      controllers: CORE_CONTROLLERS,
      actions: CORE_STEP_UP_ACTIONS,
    });
    return {
      module: CoreAppModule,
      imports: [
        LoggerModule.register(parts.logger),
        ObservabilityModule.register({
          health: parts.health,
          metrics: parts.metrics,
        }),
      ],
      controllers: CORE_CONTROLLERS as never[],
      providers: [
        { provide: CORE, useValue: parts.core },
        { provide: IDEMPOTENCY, useValue: parts.idempotency },
        { provide: APP_GUARD, useClass: InternalAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_INTERCEPTOR, useClass: RefusalStatusInterceptor },
        {
          provide: SHUTDOWN,
          useValue: { onApplicationShutdown: () => parts.close() },
        },
      ],
      exports: [CORE],
    };
  }
}
