import {
  CORE_ME_ROUTES,
  CORE_ONBOARDING_ROUTES,
  booksSetUp,
  businessStarted,
  onboardingProgress,
  productsChosen,
  registrationChecked,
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
import type { ApiClient, Place } from '../api-client';

/**
 * What the apps ask of core to set a business up (ADR 0098, ADR 0139):
 * starting it, its books, and where it stands. Only its owner may.
 *
 * Each method rejects with an ApiProblem when refused, and with an
 * ApiUnreachable when no answer came.
 */
export interface OnboardingPort {
  /**
   * Starts a business with the person as its owner. `idempotencyKey` is
   * the form's: sent again after an ApiUnreachable, it makes one business,
   * not two. Refused with IDENTITY_STRONG_FACTOR_REQUIRED (403) for a
   * person with no passkey or authenticator (ADR 0095).
   */
  startBusiness(
    request: StartBusinessRequest,
    idempotencyKey: string,
  ): Promise<BusinessStarted>;
  /** Which numbers another of the person's businesses has: a warning only. */
  checkRegistration(
    request: RegistrationCheckRequest,
  ): Promise<RegistrationChecked>;
  /** What is done, and what is next. */
  progress(place: Place, signal?: AbortSignal): Promise<OnboardingProgress>;
  /** Its chart of accounts and its first fiscal year. Safe to ask again. */
  setUpBooks(place: Place, request: SetUpBooksRequest): Promise<BooksSetUp>;
  /**
   * Its products: starts its subscription and their trials, and with its
   * books done opens it to its team. A business that has a subscription
   * keeps it (`started` false). `idempotencyKey` is the screen's: sent
   * again after an ApiUnreachable, it starts one subscription.
   */
  chooseProducts(
    place: Place,
    request: ChooseProductsRequest,
    idempotencyKey: string,
  ): Promise<ProductsChosen>;
}

/** The port over the gateway, for the web. */
export function httpOnboarding(client: ApiClient): OnboardingPort {
  return {
    startBusiness: (request, idempotencyKey) =>
      client.call(
        { method: 'POST', path: CORE_ME_ROUTES.businesses, body: request },
        businessStarted,
        { idempotencyKey },
      ),
    checkRegistration: (request) =>
      client.call(
        {
          method: 'POST',
          path: CORE_ME_ROUTES.registrationCheck,
          body: request,
        },
        registrationChecked,
      ),
    progress: (place, signal) =>
      client.call(
        { method: 'GET', path: CORE_ONBOARDING_ROUTES.progress, signal },
        onboardingProgress,
        { place },
      ),
    setUpBooks: (place, request) =>
      client.call(
        { method: 'POST', path: CORE_ONBOARDING_ROUTES.books, body: request },
        booksSetUp,
        { place },
      ),
    chooseProducts: (place, request, idempotencyKey) =>
      client.call(
        {
          method: 'POST',
          path: CORE_ONBOARDING_ROUTES.products,
          body: request,
        },
        productsChosen,
        { place, idempotencyKey },
      ),
  };
}
