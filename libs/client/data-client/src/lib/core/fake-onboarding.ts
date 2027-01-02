import type {
  BusinessStarted,
  ChooseProductsRequest,
  OnboardingProgress,
  ProductsChosen,
  RegistrationChecked,
  SetUpBooksRequest,
  StartBusinessRequest,
} from '@hk/contracts/core-api';
import type { Place } from '../api-client';
import { ApiProblem } from '../errors';
import type { FakeCore } from './fake-core';
import type { OnboardingPort } from './onboarding-port';

export interface FakeOnboardingOptions {
  /** False: starting a business is refused, as for a person with no factor. */
  readonly strongFactor?: boolean;
  /** Fields another of the person's businesses has: what the check answers. */
  readonly shared?: RegistrationChecked['shared'];
  /** How long the trials it starts last; none when 0. 30 when left out. */
  readonly trialDays?: number;
}

interface Held {
  books: boolean;
  products: boolean;
}

const ID = (n: number) =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/**
 * Core's onboarding for the screens' tests and stories, in memory. A
 * business started here joins the FakeCore given, in setup, with its
 * person as owner, as core's /me/businesses would list it.
 */
export class FakeOnboarding implements OnboardingPort {
  /** The methods called, in order: what a test checks was asked. */
  readonly calls: (keyof OnboardingPort)[] = [];
  /** The requests to start a business, as they came. */
  readonly started: StartBusinessRequest[] = [];
  /** The requests to set up books, as they came. */
  readonly books: SetUpBooksRequest[] = [];
  /** The products chosen, as they came. */
  readonly chosen: ChooseProductsRequest[] = [];
  private readonly chosenByKey = new Map<string, ProductsChosen>();
  /** What each business chose first, and keeps. */
  private readonly subscribed = new Map<string, ChooseProductsRequest>();
  private readonly held = new Map<string, Held>();
  private readonly byKey = new Map<string, BusinessStarted>();
  private next = 1;

  constructor(
    private readonly core: FakeCore,
    private readonly options: FakeOnboardingOptions = {},
  ) {}

  private progressOf(businessId: string): OnboardingProgress {
    const held = this.held.get(businessId) ?? { books: false, products: false };
    const steps = [
      { key: 'security' as const, done: true, parts: {} },
      { key: 'business' as const, done: true, parts: {} },
      { key: 'books' as const, done: held.books, parts: {} },
      { key: 'products' as const, done: held.products, parts: {} },
    ];
    const next = steps.find((step) => !step.done)?.key ?? null;
    return { steps, next, complete: next === null };
  }

  private heldFor(place: Place): Held {
    const held = this.held.get(place.businessId);
    if (held === undefined)
      throw new ApiProblem({ status: 403, code: 'IDENTITY_ACCESS_DENIED' });
    return held;
  }

  async startBusiness(request: StartBusinessRequest, idempotencyKey: string) {
    this.calls.push('startBusiness');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again;
    if (this.options.strongFactor === false)
      throw new ApiProblem({
        status: 403,
        code: 'IDENTITY_STRONG_FACTOR_REQUIRED',
      });
    this.started.push(request);
    const businessId = ID(0xb000 + this.next++);
    const tenantId = request.tenantId ?? ID(0xa000 + this.next++);
    const mainBranchId = ID(0xc000 + this.next++);
    this.held.set(businessId, { books: false, products: false });
    this.core.add({
      business: {
        businessId,
        tenantId,
        name: request.name,
        country: request.country,
        currency: request.currency ?? 'XXX',
        status: 'SETUP',
        isOwner: true,
        roleKey: 'owner',
      },
      access: {
        isOwner: true,
        roleKey: 'owner',
        permissions: [],
        branchIds: null,
        homeFocus: null,
      },
      entitlements: [],
      branches: [
        {
          id: mainBranchId,
          name: request.mainBranchName ?? 'Main',
          code: 'MAIN',
          isMain: true,
          status: 'active',
          createdAt: '2027-01-02T09:00:00.000Z',
        },
      ],
    });
    const answer = {
      businessId,
      tenantId,
      mainBranchId,
      progress: this.progressOf(businessId),
    };
    this.byKey.set(idempotencyKey, answer);
    return answer;
  }

  async checkRegistration() {
    this.calls.push('checkRegistration');
    return { shared: [...(this.options.shared ?? [])] };
  }

  async progress(place: Place) {
    this.calls.push('progress');
    this.heldFor(place);
    return this.progressOf(place.businessId);
  }

  /**
   * As core: the first choice starts the subscription and the trials, marks
   * the step done and opens the business; a later one keeps what is there.
   * A business the fake core has but this fake did not start counts as
   * having its books.
   */
  async chooseProducts(
    place: Place,
    request: ChooseProductsRequest,
    idempotencyKey: string,
  ): Promise<ProductsChosen> {
    this.calls.push('chooseProducts');
    const again = this.chosenByKey.get(idempotencyKey);
    if (again !== undefined) return again;
    const found = this.core.held(place.businessId);
    if (found === undefined)
      throw new ApiProblem({ status: 403, code: 'IDENTITY_ACCESS_DENIED' });
    const held = this.held.get(place.businessId) ?? {
      books: true,
      products: false,
    };
    this.held.set(place.businessId, held);
    const started = !held.products;
    const days = this.options.trialDays ?? 30;
    const trialEndsAt =
      started && days > 0
        ? new Date(Date.UTC(2027, 0, 2 + days)).toISOString()
        : null;
    if (started) {
      this.chosen.push(request);
      this.subscribed.set(place.businessId, request);
      held.products = true;
      const standing = days > 0 ? ('TRIAL' as const) : ('ACTIVE' as const);
      this.core.add({
        ...found,
        business: {
          ...found.business,
          status: held.books ? 'ACTIVE' : found.business.status,
        },
        entitlements: [
          ...found.entitlements.filter(
            (each) => !request.products.some((key) => key === each.product),
          ),
          ...request.products.map((product) => ({
            product,
            standing,
            endsAt: trialEndsAt,
            nextChangeAt: trialEndsAt,
            included: {},
          })),
        ],
      });
    }
    const kept = this.subscribed.get(place.businessId) ?? request;
    const answer: ProductsChosen = {
      started,
      products: [...kept.products],
      cycle: kept.cycle,
      trialEndsAt,
      progress: this.progressOf(place.businessId),
    };
    this.chosenByKey.set(idempotencyKey, answer);
    return answer;
  }

  async setUpBooks(place: Place, request: SetUpBooksRequest) {
    this.calls.push('setUpBooks');
    this.books.push(request);
    const held = this.heldFor(place);
    const created = !held.books;
    held.books = true;
    return {
      chartCreated: created,
      fiscalYearOpened: created
        ? { startDate: '2027-01-01', endDate: '2027-12-31' }
        : null,
      progress: this.progressOf(place.businessId),
    };
  }
}
