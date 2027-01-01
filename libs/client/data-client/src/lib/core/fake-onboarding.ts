import type {
  BusinessStarted,
  OnboardingProgress,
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
