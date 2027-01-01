import {
  CORE_ME_ROUTES,
  CORE_ONBOARDING_ROUTES,
  chooseProductsRequest,
  registrationCheckRequest,
  setUpBooksRequest,
  startBusinessRequest,
  type BooksSetUp,
  type BusinessStarted,
  type ChooseProductsRequest,
  type OnboardingProgress,
  type ProductsChosen,
  type RegistrationCheckRequest,
  type RegistrationChecked,
  type SetUpBooksRequest,
  type StartBusinessRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import {
  CurrentPrincipal,
  RequirePerson,
  type PersonPrincipal,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import {
  Idempotent,
  IdempotencyExempt,
  ZodValidationPipe,
} from '@hk/platform/nest';
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

/**
 * Setting a business up (@hk/contracts/core-api, ADR 0055, ADR 0098).
 *
 * Creating one takes a person token: there is no business to be in yet.
 * The other steps take a user token of the new business, which the gateway
 * mints for its owner alone while it is being set up.
 *
 * They name no permission, because none allows them: they are the owner's,
 * which the use case checks from the membership.
 */
@Controller()
export class OnboardingController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  /**
   * The one step that cannot tell it was asked for twice: its key is what
   * keeps a retry from making a second business.
   */
  @Post(CORE_ME_ROUTES.businesses)
  @HttpCode(201)
  @RequirePerson()
  @Idempotent({ transactions: 'own' })
  async start(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(startBusinessRequest))
    input: StartBusinessRequest,
  ): Promise<BusinessStarted> {
    const made = await this.core.onboarding.startBusiness({
      ...input,
      userId: person.userId,
    });
    // No registration number: the answer is kept with the key.
    return {
      businessId: made.business.id,
      tenantId: made.tenant.id,
      mainBranchId: made.mainBranch.id,
      progress: made.progress,
    };
  }

  /**
   * Which of the numbers given another of the person's own businesses
   * already has (ADR 0139). A person token: it is asked before the first
   * business exists, and when one changes its numbers. The answer names
   * the field and the business, never a number.
   */
  @Post(CORE_ME_ROUTES.registrationCheck)
  @HttpCode(200)
  @RequirePerson()
  @IdempotencyExempt('a question: it changes nothing')
  async checkRegistration(
    @CurrentPrincipal() person: PersonPrincipal,
    @Body(new ZodValidationPipe(registrationCheckRequest))
    input: RegistrationCheckRequest,
  ): Promise<RegistrationChecked> {
    const shared = await this.core.onboarding.checkRegistration({
      userId: person.userId,
      country: input.country,
      registration: input.registration,
      ...(input.businessId === undefined
        ? {}
        : { businessId: input.businessId }),
    });
    return { shared };
  }

  @Get(CORE_ONBOARDING_ROUTES.progress)
  async progress(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<OnboardingProgress> {
    return this.core.onboarding.getProgress(await inBusiness(this.core, user));
  }

  @Post(CORE_ONBOARDING_ROUTES.books)
  @HttpCode(200)
  @Idempotent({ transactions: 'own' })
  async books(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(setUpBooksRequest)) input: SetUpBooksRequest,
  ): Promise<BooksSetUp> {
    const { chartCreated, fiscalYearOpened, progress } =
      await this.core.onboarding.setUpBooks({
        ...(await inBusiness(this.core, user)),
        chart: input.chart,
      });
    return {
      chartCreated,
      fiscalYearOpened: fiscalYearOpened && {
        startDate: fiscalYearOpened.startDate,
        endDate: fiscalYearOpened.endDate,
      },
      progress,
    };
  }

  @Post(CORE_ONBOARDING_ROUTES.products)
  @HttpCode(200)
  @Idempotent({ transactions: 'own' })
  async products(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(chooseProductsRequest))
    input: ChooseProductsRequest,
  ): Promise<ProductsChosen> {
    const { started, subscription, progress } =
      await this.core.onboarding.chooseProducts({
        ...(await inBusiness(this.core, user)),
        products: input.products,
        cycle: input.cycle,
      });
    return {
      started,
      products: [...subscription.subscription.products],
      cycle: subscription.subscription.cycle,
      trialEndsAt: subscription.trialEndsAt,
      progress,
    };
  }
}
