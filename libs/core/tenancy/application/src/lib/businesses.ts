import {
  TENANCY_ERRORS,
  TENANCY_RULES,
  isBusinessSetupStep,
  MAIN_BRANCH,
  lockedIdentityChanges,
  missingRegistration,
  parseBusinessIdentity,
  parseLocationName,
  parseRegistration,
  parseTenancyName,
  registrationNumbers,
  sharedRegistrationNumbers,
  withSetupStepDone,
  type Branch,
  type Business,
  type RegisteredBusiness,
  type SharedRegistrationNumber,
  type BusinessIdentity,
  type BusinessIdentityInput,
  type Tenant,
} from '@hk/core/tenancy/domain';
import type { Clock } from '@hk/platform/universal';
import {
  businessNotFound,
  denied,
  enterBusiness,
  failure,
  type Actor,
} from './entry';
import type {
  BranchRepository,
  BusinessAccess,
  BusinessPacks,
  BusinessRepository,
  BusinessScope,
  RegistrationIndex,
  TenancyAudit,
  TenancyUnitOfWork,
  TenantRepository,
} from './ports';

/**
 * Accounts and businesses: creating a business, entering one, changing
 * what it is, and finishing its set-up.
 *
 * None of these runs offline. A device works with the copy of the business
 * it received when it last synced.
 */
export const BUSINESS_USE_CASES = {
  createBusiness: { name: 'core.tenancy.create_business', offline: false },
  openBusiness: { name: 'core.tenancy.open_business', offline: false },
  viewBusiness: { name: 'core.tenancy.view_business', offline: false },
  updateBusiness: { name: 'core.tenancy.update_business', offline: false },
  completeSetupStep: {
    name: 'core.tenancy.complete_setup_step',
    offline: false,
  },
  businessName: { name: 'core.tenancy.business_name', offline: false },
  findSharedRegistration: {
    name: 'core.tenancy.find_shared_registration',
    offline: false,
  },
} as const;

export type { Actor } from './entry';

export interface BusinessesOptions {
  tenants: TenantRepository;
  businesses: BusinessRepository;
  branches: BranchRepository;
  unitOfWork: TenancyUnitOfWork;
  packs: BusinessPacks;
  access: BusinessAccess;
  /** Optional: where changes are recorded. */
  audit?: TenancyAudit;
  /**
   * Where the ID numbers are mirrored for HK's staff (ADR 0141). Optional
   * here, as tests of other things leave it out; the server's assembly
   * always gives it, and a test there says so.
   */
  registrationIndex?: RegistrationIndex;
  clock: Clock;
  /** Makes ids. A UUID v7 generator in production. */
  newId: () => string;
}

export interface BusinessesService {
  /**
   * Creates a business in status SETUP, with its main branch and with the
   * person as its owner. With
   * no `tenantId` it opens a new account for it; with one, the business
   * joins that account, which the person must own.
   */
  createBusiness(
    input: BusinessIdentityInput & {
      /** The signed-in person. They become the owner. */
      userId: string;
      country: string;
      /** An account the person already owns, to add the business to. */
      tenantId?: string | null;
      /** The new account's name. The business's name when left out. */
      tenantName?: unknown;
      /** What to call the business's first branch. "Main" when left out. */
      mainBranchName?: unknown;
    },
  ): Promise<{ tenant: Tenant; business: Business; mainBranch: Branch }>;
  /**
   * The business a request is for, for someone identity has already let
   * in. Refuses anyone but the owner while the business is being set up.
   */
  openBusiness(input: {
    scope: BusinessScope;
    actor: Actor;
  }): Promise<Business>;
  /**
   * The business as the person may see it. Its ID numbers are left out for
   * anyone who may not change them, and `hiddenFields` names those that
   * are there but not shown. `registrationMissing` names the required
   * fields it has not filled in yet (ADR 0139): which ones, never a value.
   */
  viewBusiness(input: { scope: BusinessScope; actor: Actor }): Promise<{
    business: Business;
    hiddenFields: string[];
    registrationMissing: string[];
  }>;
  /**
   * Changes what the business is. Only what is given changes. The country
   * and the currency never change; the fiscal year and the accounting
   * basis only during set-up.
   */
  updateBusiness(input: {
    scope: BusinessScope;
    actor: Actor;
    changes: BusinessIdentityInput;
    /** The step-up that allowed it, for the record (ADR 0099). */
    stepUpId?: string;
  }): Promise<Business>;
  /**
   * Marks a set-up step finished. The last one opens the business to its
   * members. Only the owner may; onboarding calls this as the owner.
   */
  completeSetupStep(input: {
    scope: BusinessScope;
    actor: Actor;
    step: string;
  }): Promise<Business>;
  /**
   * The name a business trades under, or null when there is no such
   * business. For messages sent on its behalf; it checks nobody's access,
   * so it is not to be exposed as a route.
   */
  businessName(scope: BusinessScope): Promise<string | null>;
  /**
   * Which of the registration numbers given the other businesses already
   * have (ADR 0139): a warning to give, never a refusal. The numbers are
   * checked against the country's fields first, as when they are saved,
   * but none is required. It reads nothing: the caller brings the other
   * businesses, of one person, and may only bring those it may see.
   */
  findSharedRegistration(input: {
    country: string;
    registration: unknown;
    others: readonly RegisteredBusiness[];
  }): SharedRegistrationNumber[];
}

const mayUpdate = (actor: Actor): boolean =>
  actor.isOwner || actor.permissions.includes('business:update');

const identityOf = (business: Business): BusinessIdentity => ({
  name: business.name,
  legalName: business.legalName,
  legalForm: business.legalForm,
  currency: business.currency,
  timeZone: business.timeZone,
  fiscalYearStartMonth: business.fiscalYearStartMonth,
  accountingBasis: business.accountingBasis,
  registration: business.registration,
});

/** The names of the identity fields that differ, for the audit trail. */
const changedFields = (
  before: BusinessIdentity,
  after: BusinessIdentity,
): string[] =>
  (Object.keys(after) as (keyof BusinessIdentity)[]).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );

export const createBusinesses = (
  options: BusinessesOptions,
): BusinessesService => {
  const {
    tenants,
    businesses,
    branches,
    unitOfWork,
    packs,
    access,
    audit,
    registrationIndex,
    clock,
    newId,
  } = options;

  const nowIso = (): string => clock.now().toISOString();

  const createBusiness: BusinessesService['createBusiness'] = async (input) => {
    const pack = packs.find(input.country);
    if (!pack.ok) throw pack.error;
    const identity = parseBusinessIdentity(input, pack.value);
    if (!identity.ok) throw identity.error;

    const branchName = parseLocationName(
      input.mainBranchName ?? MAIN_BRANCH.name,
    );
    if (!branchName.ok) throw branchName.error;

    const joining = input.tenantId ?? null;
    const tenantName =
      joining === null
        ? parseTenancyName(input.tenantName ?? identity.value.name)
        : null;
    if (tenantName && !tenantName.ok) throw tenantName.error;

    // Outside any business: the account to join, or room for a new one.
    const existing = await unitOfWork.system(async () => {
      if (joining !== null) {
        const tenant = await tenants.findById(joining);
        // An account that does not exist and one that is someone else's
        // get the same answer.
        if (!tenant || tenant.ownerUserId !== input.userId) throw denied();
        return tenant;
      }
      if (
        (await tenants.countOwnedBy(input.userId)) >=
        TENANCY_RULES.maxTenantsPerOwner
      ) {
        throw failure(
          TENANCY_ERRORS.TENANT_LIMIT,
          'You own as many accounts as are allowed. Add the business to one of them.',
          'conflict',
          { max: TENANCY_RULES.maxTenantsPerOwner },
        );
      }
      return null;
    });

    const tenant: Tenant = existing ?? {
      id: newId(),
      name: tenantName?.ok ? tenantName.value : identity.value.name,
      ownerUserId: input.userId,
      businessCount: 1,
      createdAt: nowIso(),
    };
    const business: Business = {
      ...identity.value,
      id: newId(),
      tenantId: tenant.id,
      country: pack.value.code,
      status: 'SETUP',
      setupStepsDone: [],
      createdAt: nowIso(),
      version: 1,
    };
    const scope: BusinessScope = {
      tenantId: tenant.id,
      businessId: business.id,
    };
    // Every business has somewhere to work from its first moment.
    const mainBranch: Branch = {
      id: newId(),
      name: branchName.value,
      code: MAIN_BRANCH.code,
      isMain: true,
      status: 'active',
      createdAt: nowIso(),
      version: 1,
    };

    // Inside the new business: the account's place for it, the business,
    // its main branch and its owner's access, together or not at all.
    await unitOfWork.tenant(scope, async () => {
      if (existing) {
        if (
          !(await tenants.claimBusinessSlot(
            tenant.id,
            TENANCY_RULES.maxBusinessesPerTenant,
          ))
        ) {
          throw failure(
            TENANCY_ERRORS.BUSINESS_LIMIT,
            'The account has as many businesses as are allowed.',
            'conflict',
            { max: TENANCY_RULES.maxBusinessesPerTenant },
          );
        }
      } else {
        await tenants.create(tenant);
      }
      await businesses.create(business);
      await registrationIndex?.replace({
        country: business.country,
        numbers: registrationNumbers(
          business.registration,
          pack.value.business.registrationFields,
        ),
      });
      await branches.create(mainBranch);
      await access.provisionBusiness({ scope, ownerUserId: input.userId });
      await audit?.record(scope, {
        actorUserId: input.userId,
        action: 'create',
        entityType: 'core.business',
        entityId: business.id,
        // What kind of business, never its registration numbers.
        details: {
          country: business.country,
          legalForm: business.legalForm,
          currency: business.currency,
          newAccount: existing === null,
        },
      });
    });

    return {
      tenant: existing
        ? { ...existing, businessCount: existing.businessCount + 1 }
        : tenant,
      business,
      mainBranch,
    };
  };

  const openBusiness: BusinessesService['openBusiness'] = (input) =>
    unitOfWork.tenant(input.scope, () =>
      enterBusiness(businesses, input.actor),
    );

  const viewBusiness: BusinessesService['viewBusiness'] = async (input) => {
    const business = await openBusiness(input);
    const pack = packs.find(business.country);
    if (!pack.ok) throw pack.error;
    const registrationMissing = missingRegistration(
      business.registration,
      pack.value.business.registrationFields,
    );
    if (mayUpdate(input.actor))
      return { business, hiddenFields: [], registrationMissing };
    // A value under a key the pack no longer has is hidden too.
    const shown = new Set(
      pack.value.business.registrationFields
        .filter((field) => !field.sensitive)
        .map((field) => field.key),
    );
    const details = Object.entries(business.registration);
    return {
      business: {
        ...business,
        registration: Object.fromEntries(
          details.filter(([key]) => shown.has(key)),
        ),
      },
      hiddenFields: details
        .map(([key]) => key)
        .filter((key) => !shown.has(key)),
      registrationMissing,
    };
  };

  const updateBusiness: BusinessesService['updateBusiness'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      const { actor, scope } = input;
      const business = await enterBusiness(businesses, actor);
      if (!mayUpdate(actor)) throw denied();
      const pack = packs.find(business.country);
      if (!pack.ok) throw pack.error;

      // What is not given stays as it is. The whole identity is then
      // checked again, as it was when the business was created.
      const before = identityOf(business);
      const given = Object.fromEntries(
        Object.entries(input.changes).filter(
          ([, value]) => value !== undefined,
        ),
      );
      const next = parseBusinessIdentity({ ...before, ...given }, pack.value);
      if (!next.ok) throw next.error;

      const locked = lockedIdentityChanges(business, next.value);
      if (locked.length > 0) {
        throw failure(
          TENANCY_ERRORS.FIELD_LOCKED,
          'This can no longer be changed for the business.',
          'conflict',
          { field: locked[0] ?? null },
        );
      }
      const fields = changedFields(before, next.value);
      if (fields.length === 0) return business;

      const updated = await businesses.update({ ...business, ...next.value });
      if (fields.includes('registration')) {
        await registrationIndex?.replace({
          country: updated.country,
          numbers: registrationNumbers(
            updated.registration,
            pack.value.business.registrationFields,
          ),
        });
      }
      await audit?.record(scope, {
        actorUserId: actor.userId,
        action: 'update',
        entityType: 'core.business',
        entityId: business.id,
        // Which fields, never their values.
        details: {
          fields,
          ...(input.stepUpId === undefined ? {} : { stepUpId: input.stepUpId }),
        },
      });
      return updated;
    });

  const completeSetupStep: BusinessesService['completeSetupStep'] = (input) =>
    unitOfWork.tenant(input.scope, async () => {
      const { actor, scope, step } = input;
      if (!actor.isOwner) throw denied();
      if (!isBusinessSetupStep(step)) {
        throw failure(
          TENANCY_ERRORS.SETUP_STEP_INVALID,
          'That is not a set-up step.',
          'validation',
        );
      }
      const business = await businesses.find();
      if (!business) throw businessNotFound();
      // Finishing a step twice changes nothing and records nothing.
      if (business.setupStepsDone.includes(step)) return business;

      const updated = await businesses.update({
        ...business,
        ...withSetupStepDone(business, step),
      });
      await audit?.record(scope, {
        actorUserId: actor.userId,
        action: 'update',
        entityType: 'core.business',
        entityId: business.id,
        details: {
          change: 'setup_step',
          step,
          status: updated.status,
          opened: business.status === 'SETUP' && updated.status === 'ACTIVE',
        },
      });
      return updated;
    });

  const businessName: BusinessesService['businessName'] = (scope) =>
    unitOfWork.tenant(
      scope,
      async () => (await businesses.find())?.name ?? null,
    );

  const findSharedRegistration: BusinessesService['findSharedRegistration'] = (
    input,
  ) => {
    const pack = packs.find(input.country);
    if (!pack.ok) throw pack.error;
    const fields = pack.value.business.registrationFields;
    // Each number in its canonical form, as it would be saved; nothing is
    // required, as only what was given is compared.
    const given = parseRegistration(
      input.registration,
      fields.map((field) => ({ ...field, required: false })),
    );
    if (!given.ok) throw given.error;
    return sharedRegistrationNumbers(given.value, input.others, fields);
  };

  return {
    createBusiness,
    openBusiness,
    viewBusiness,
    updateBusiness,
    completeSetupStep,
    businessName,
    findSharedRegistration,
  };
};
