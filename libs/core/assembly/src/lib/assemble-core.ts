import {
  createAccountsAudit,
  createChartOfAccounts,
  createChartReader,
  createPackChartProfiles,
  type ChartOfAccountsService,
} from '@hk/core/accounts/application';
import {
  PgAccountRepository,
  createPgAccountsUnitOfWork,
} from '@hk/core/accounts/infra-pg';
import type {
  BillingOptions,
  BillingService,
  ChargingOptions,
  ChargingService,
  UsageReader,
  ChangesService,
  TaxStandingsService,
} from '@hk/core/billing/application';
import {
  createMessenger,
  type MessengerOptions,
} from '@hk/core/comms/application';
import {
  createEntitlements,
  createEntitlementsAudit,
  type BillingSettings,
  type EntitlementsService,
} from '@hk/core/entitlements/application';
import {
  PgClaimRepository,
  PgPolicyStore,
  createPgEntitlementsUnitOfWork,
} from '@hk/core/entitlements/infra-pg';
import {
  createAuditLog,
  createAuditTrails,
  type AuditTrailsService,
} from '@hk/core/audit/application';
import {
  PgAccountAuditStore,
  createPgAuditTrailsUnitOfWork,
  nodeSha256,
} from '@hk/core/audit/infra-pg';
import {
  createAccess,
  createAccessAudit,
  createAccountAudit,
  createAccounts,
  createActionStepUp,
  createAuthenticators,
  createIdentifierChanges,
  createInvites,
  createLogSecurityAlerts,
  createMessengerIdentifierChangeNotices,
  createMessengerRecoveryNotices,
  createPasskeys,
  createRecovery,
  createSessions,
  createStrongFactors,
  coreStepUpSummaries,
  type AccessService,
  type ActionStepUp,
  type Authenticators,
  type IdentifierChanges,
  type RequestFingerprint,
  type SecretBox,
  type StepUpTokenIssuer,
  type InvitesService,
  type PasskeyVerifier,
  type Passkeys,
  type Accounts,
  type Recovery,
  type Sessions,
} from '@hk/core/identity/application';
import {
  PgAuthenticatorRepository,
  PgBackupCodeRepository,
  PgInviteRepository,
  PgPasskeyChallengeRepository,
  PgPasskeyRepository,
  PgInviteTokenDirectory,
  PgMembershipDirectory,
  PgMembershipRepository,
  PgOtpRepository,
  PgPasswordAttemptsRepository,
  PgRoleRepository,
  PgSessionRepository,
  PgStepUpLockoutRepository,
  PgStepUpStartRepository,
  PgPendingSignInRepository,
  PgIdentifierChangeRepository,
  PgRecoveryRepository,
  PgUserRepository,
  createArgon2idPasswordHasher,
  createHmacOtpCodec,
  createNodeTokenCodec,
  createPgAccessUnitOfWork,
  createPgIdentityUnitOfWork,
  type Argon2idParameters,
} from '@hk/core/identity/infra-pg';
import {
  createTotpEngine,
  secureBackupCodeMaker,
} from '@hk/core/identity/infra-totp';
import {
  auditPlatformTrail,
  createStaff,
  type StaffService,
} from '@hk/core/staff/application';
import { createPgStaffStore } from '@hk/core/staff/infra-pg';
import {
  createAccountLedger,
  createLedger,
  createContactLedger,
  createLedgerAudit,
  createLedgerReports,
  createOpeningBalances,
  createStartingMoney,
  createPackLedgerProfiles,
  type LedgerReportsService,
  type LedgerService,
  type OpeningBalancesService,
  type StartingMoneyService,
} from '@hk/core/ledger/application';
import {
  createContacts,
  type ContactsService,
} from '@hk/core/contacts/application';
import {
  createPgContactsUnitOfWork,
  PgContactRepository,
} from '@hk/core/contacts/infra-pg';
import {
  createChartContacts,
  createContactCollectives,
  createContactsAudit,
  createNoContactUsage,
  createPackContactProfiles,
} from './assemble-contacts';
import {
  createCatalog,
  type CatalogService,
} from '@hk/core/catalog/application';
import {
  createPgCatalogUnitOfWork,
  PgCatalogRepository,
} from '@hk/core/catalog/infra-pg';
import {
  createCatalogAudit,
  createNoCatalogUsage,
  createPackCatalogProfiles,
} from './assemble-catalog';
import {
  createLayouts,
  createNumbering,
  type LayoutService,
  type NumberingService,
  type PdfRenderer,
} from '@hk/core/documents/application';
import {
  createPgDocumentsUnitOfWork,
  PgDocumentStyleRepository,
  PgNumberingRepository,
} from '@hk/core/documents/infra-pg';
import type {
  CreateStreamHasher,
  FileStorage,
} from '@hk/core/files/application';
import {
  createPgUnitOfWork as createPgFilesUnitOfWork,
  PgFileCleanups,
  PgFileRecords,
} from '@hk/core/files/infra-pg';
import { createFileAccess, type FileAccess } from './assemble-files';
import { createJournalEvents } from './assemble-journal-events';
import {
  createDocumentSettings,
  createDocumentsAudit,
  createNoPdfRenderer,
  createPackLayoutProfiles,
  createPackNumberingProfiles,
  type DocumentSettings,
} from './assemble-documents';
import {
  PgLedgerRepository,
  createPgLedgerUnitOfWork,
} from '@hk/core/ledger/infra-pg';
import {
  createOnboarding,
  type OnboardingService,
} from '@hk/core/onboarding/application';
import type { CoreTables } from '@hk/core/schema';
import { CORE_STEP_UP_ACTIONS } from '@hk/contracts/core-api';
import { assembleBilling, createCoreTrails } from './assemble-billing';
import { stepUpRulesOf } from './step-up-rules';
import {
  createBusinessGate,
  createBusinessNames,
  createBusinessOwnership,
  createBusinessProfiles,
  createBusinessToday,
  createBusinesses,
  countryRequirements,
  createLegalChangePreview,
  createDetails,
  createLocations,
  createRegistrationReview,
  createSettings,
  createTenancyAudit,
  type BusinessesService,
  type CountryRequirements,
  type DetailsService,
  type LocationsService,
  type RegistrationReviewService,
} from '@hk/core/tenancy/application';
import {
  PgBranchRepository,
  PgBusinessRepository,
  PgRegistrationIndex,
  PgSettingsRepository,
  PgTenantRepository,
  PgWarehouseRepository,
  createPgTenancyUnitOfWork,
} from '@hk/core/tenancy/infra-pg';
import { TENANCY_ERRORS } from '@hk/core/tenancy/domain';
import type { PackRegistry } from '@hk/country-packs/kernel';
import { requireTenantContext, type Database } from '@hk/platform/db';
import { DomainError, isDomainError, type Clock } from '@hk/platform/universal';

/**
 * Core, put together for a server (ADR 0057, ADR 0064).
 *
 * Each service of core says what it needs from the others as a port, and
 * the service that can answer writes the answer in its own lib. This is
 * the one place that names both sides and hands each service its answers,
 * over PostgreSQL.
 *
 * There is no rule of the business here. If a line below decides anything,
 * it belongs in the lib of the service that owns the decision.
 */
export interface AssembleCoreOptions {
  /**
   * One database object for every service. A unit of work of one service
   * joins the one another service has open only on the same object, which
   * is what lets billing and entitlements save together or not at all.
   */
  database: Database;
  /** Every table of core, in the schema the database has them in. */
  tables: CoreTables;
  /** The countries this deployment serves. */
  packs: PackRegistry;
  /**
   * The key of the registration index's fingerprints (ADR 0141): at least
   * 32 bytes. Changing it needs the backfill command run again.
   */
  registrationIndexKey: Uint8Array;
  clock: Clock;
  /** Makes ids: a UUID v7 generator. */
  newId: () => string;
  identity: {
    /** Keys the one-time codes. At least 32 bytes, from the secret store. */
    otpSecret: Uint8Array;
    /** How hard a password is to hash. Leave out for the defaults; tests lower it. */
    passwordHashing?: Argon2idParameters;
    /** The name people see in a message: "Your HK code is …". */
    appName: string;
    /**
     * The address an invited person opens, built around the invite's
     * secret token (ADR 0084). A deployment setting, never decided here.
     */
    inviteLink: (token: string) => string;
    /**
     * The address an invitation to HK's staff opens, built around its
     * secret token (ADR 0120, ADR 0122). A deployment setting.
     */
    staffInviteLink: (token: string) => string;
    /**
     * The address a recovery notice's cancel link opens, built around its
     * secret token (ADR 0090). A deployment setting, never decided here.
     */
    recoveryLink: (token: string) => string;
    /**
     * The address the cancel link of a phone number or email change opens,
     * built around its secret token (ADR 0092). A deployment setting.
     */
    identifierChangeLink: (token: string) => string;
    /**
     * Where security alerts and undelivered recovery notices are written:
     * the service logger's warn (ADR 0090). Ids only reach it.
     */
    warn: (message: string, fields: Record<string, unknown>) => void;
    /**
     * Checks passkey ceremonies for the deployment's domain, or null when
     * passkeys are off: no domain has been chosen (ADR 0085).
     */
    passkeyVerifier: PasskeyVerifier | null;
    /** Step-up for sensitive actions (ADR 0086). */
    stepUp: {
      /** Signs the tokens an action's route checks. */
      tokens: StepUpTokenIssuer;
      /**
       * The fingerprint of a request, exactly as the routes take it: the
       * idempotency layer's.
       */
      fingerprint: RequestFingerprint;
    };
    /**
     * Seals the authenticator apps' secrets (ADR 0087), with keys from the
     * secret store, never the database.
     */
    authenticatorSecrets: SecretBox;
  };
  /** How messages leave: one sender per channel the deployment has. */
  senders: MessengerOptions;
  /** HK's own billing settings, in whole days. */
  billingSettings: BillingSettings;
  /**
   * Makes PDFs (ADR 0043). Absent or null where core has no PDF service: a
   * PDF asked for is then answered "not now" (ADR 0111).
   */
  pdfRenderer?: PdfRenderer | null;
  /**
   * Where files' bytes are kept, and how they are hashed (ADR 0112). Absent
   * or null where core has no object store: files are then refused "not
   * now", and documents show no logo.
   */
  files?: { storage: FileStorage; createHasher: CreateStreamHasher } | null;
}

export interface Core {
  /** Identity: signing up and proving who one is. */
  accounts: Accounts;
  /** Identity: signing in, and whose a token is. */
  sessions: Sessions;
  /** Identity: who may do what in which business. */
  access: AccessService;
  /** Identity: inviting people into a business, and taking an invite up. */
  invites: InvitesService;
  /** Identity: passkeys, or null when the deployment has them off. */
  passkeys: Passkeys | null;
  /** Identity: proving it is you before a sensitive action (ADR 0086). */
  stepUp: ActionStepUp;
  /** Identity: the authenticator app and backup codes (ADR 0087). */
  authenticators: Authenticators;
  /** Identity: getting an account back without its strong factors (ADR 0090). */
  recovery: Recovery;
  /** Identity: adding or changing a phone number or email (ADR 0092). */
  identifierChanges: IdentifierChanges;
  businesses: BusinessesService;
  /**
   * Tenancy: that the tenant has this business, for HK's staff, who name it
   * in a route (ADR 0125). Rejects with TENANCY_BUSINESS_NOT_FOUND when it
   * has none. Read in the business's transaction when one is open.
   */
  businessOnRecord(scope: {
    tenantId: string;
    businessId: string;
  }): Promise<void>;
  /** Tenancy: what each country served asks of a business. */
  countries: readonly CountryRequirements[];
  locations: LocationsService;
  /** Tenancy: how to reach the business and its branches (ADR 0115). */
  details: DetailsService;
  chart: ChartOfAccountsService;
  ledger: LedgerService;
  /** What the accounts held on the first day the books were kept here. */
  openingBalances: OpeningBalancesService;
  /** The money a new business's owners put in, and the costs they paid (ADR 0142). */
  startingMoney: StartingMoneyService;
  /** What the books add up to. */
  reports: LedgerReportsService;
  /** Customers, suppliers and the others the business deals with. */
  contacts: ContactsService;
  /** What the business sells and buys, and how it is organised. */
  catalog: CatalogService;
  /** How documents are numbered and how they look (ADR 0111). */
  documents: {
    numbering: NumberingService;
    layouts: LayoutService;
    settings: DocumentSettings;
  };
  /** Uploading files, and reading each through what owns it (ADR 0112). */
  files: FileAccess;
  /** Reading the audit trails: a business's, and a person's own. */
  audit: AuditTrailsService;
  entitlements: EntitlementsService;
  billing: BillingService;
  charging: ChargingService;
  /** Changing a subscription: its products, its cycle, cancelling. */
  subscriptionChanges: ChangesService;
  /** HK's own standing for tax in each country (ADR 0127). */
  taxStandings: TaxStandingsService;
  /** ID numbers held in several accounts, for HK's staff (ADR 0141). */
  registrationReview: RegistrationReviewService;
  /**
   * Mirrors every business's ID numbers into the index again, one business
   * at a time, each inside its own wall: the operator's backfill (ADR 0141).
   * Safe to run again. Never a route.
   */
  indexEveryRegistration(): Promise<{ indexed: number; missing: number }>;
  /** What a business uses of what billing counts. */
  usage: UsageReader;
  onboarding: OnboardingService;
  /** HK's own staff: joining, signing in, roles (ADR 0120). Platform-wide. */
  staff: StaffService;
  /**
   * What some services were made from, for a test that needs one of them
   * again with a single piece replaced: a store that fails, a server that
   * stops half-way. Nothing else reads this.
   */
  parts: {
    billing: BillingOptions;
    charging: ChargingOptions;
  };
}

export const assembleCore = (options: AssembleCoreOptions): Core => {
  const { database, tables, packs, clock, newId } = options;
  // Some services read the time as text.
  const now = { now: (): string => clock.now().toISOString() };

  // Entitlements: asked by identity, the chart and billing, inside their units of work.
  const entitlementsStorage = {
    claims: new PgClaimRepository(tables),
    policies: new PgPolicyStore(tables),
    unitOfWork: createPgEntitlementsUnitOfWork(database),
  };
  // The audit trails (ADR 0023): each business's, HK's platform trail
  // (ADR 0120), and each account's own, for what happens outside any
  // business. Written in the transaction of the change they record, or not
  // at all.
  const trails = createCoreTrails({ tables, clock, newId });
  const businessTrail = trails.business;
  const entitlements = createEntitlements({
    ...entitlementsStorage,
    clock: now,
    newId,
    // Grants and HK's policy, in the business's trail and the platform's
    // (ADR 0125).
    audit: createEntitlementsAudit(trails.business, trails.recordPlatform),
  });
  const accountTrail = createAuditLog({
    store: new PgAccountAuditStore(tables.accountAuditEvents),
    sha256: nodeSha256,
    clock,
    newId,
  });

  // Identity.
  const users = new PgUserRepository(tables);
  // What signing up and signing in are both made from: one person, one
  // password, one code, whichever of the two they come through.
  const identityParts = {
    // Sign-ups, sign-ins, passwords changed: the account's own trail.
    audit: createAccountAudit(accountTrail),
    users,
    otps: new PgOtpRepository(tables),
    sessions: new PgSessionRepository(tables),
    passwordAttempts: new PgPasswordAttemptsRepository(tables),
    // Holds a phone number or email changed away from, and keeps a new one
    // from starting a recovery, for seven days (ADR 0092).
    identifierChanges: new PgIdentifierChangeRepository(tables),
    unitOfWork: createPgIdentityUnitOfWork(database),
    passwordHasher: createArgon2idPasswordHasher(
      options.identity.passwordHashing,
    ),
    otpCodec: createHmacOtpCodec(options.identity.otpSecret),
    messenger: createMessenger(options.senders),
    clock,
    newId,
    appName: options.identity.appName,
  };
  const authenticatorRows = new PgAuthenticatorRepository(tables);
  const backupCodeRows = new PgBackupCodeRepository(tables);
  const passkeyRows = new PgPasskeyRepository(tables);
  const accessUnitOfWork = createPgAccessUnitOfWork(database);
  const membershipDirectory = new PgMembershipDirectory(tables);
  // Who must have a passkey or the authenticator, and whether they do
  // (ADR 0094): asked at sign-in and on every request, and the sign-outs
  // a change of role brings.
  const strongFactors = createStrongFactors({
    unitOfWork: identityParts.unitOfWork,
    accessUnitOfWork,
    directory: membershipDirectory,
    passkeys: passkeyRows,
    authenticators: authenticatorRows,
    sessions: identityParts.sessions,
    clock,
    onFailure: (fields) =>
      options.identity.warn('sessions not ended after a change of role', {
        ...fields,
      }),
  });
  // Before accounts and sessions: a person with one signs in, and resets
  // their password, in two steps (ADR 0087, ADR 0088).
  const authenticators = createAuthenticators({
    ...identityParts,
    authenticators: authenticatorRows,
    backupCodes: backupCodeRows,
    totp: createTotpEngine(),
    secretBox: options.identity.authenticatorSecrets,
    makeBackupCode: secureBackupCodeMaker,
    strongFactors,
  });
  const tokenCodec = createNodeTokenCodec();
  // A completed sign-up signs in, with the same tokens as any sign-in
  // (ADR 0133).
  const accounts = createAccounts({
    ...identityParts,
    authenticators,
    verifySignIn: { tokenCodec, strongFactors },
  });
  // A sign-in with a strong factor cancels an open recovery (ADR 0090).
  // Recovery is made after tenancy, which it asks about owners, so it is
  // looked up when a sign-in happens. A failure is written down, never
  // thrown: the session has started either way.
  let recoveryOnceMade: Recovery | null = null;
  const afterStrongSignIn = async (userId: string): Promise<void> => {
    try {
      await recoveryOnceMade?.cancelRecoveryOnSignIn({ userId });
    } catch (error) {
      options.identity.warn('recovery not cancelled after a strong sign-in', {
        userId,
        err: error,
      });
    }
  };
  const sessions = createSessions({
    ...identityParts,
    tokenCodec,
    pendingSignIns: new PgPendingSignInRepository(tables),
    authenticators,
    afterStrongSignIn,
    strongFactors,
  });
  const { passkeyVerifier } = options.identity;
  const passkeys = passkeyVerifier
    ? createPasskeys({
        ...identityParts,
        passkeys: passkeyRows,
        passkeyChallenges: new PgPasskeyChallengeRepository(tables),
        verifier: passkeyVerifier,
        tokenCodec,
        afterStrongSignIn,
        strongFactors,
      })
    : null;
  const memberships = new PgMembershipRepository(tables);
  const accessAudit = createAccessAudit(businessTrail);
  const roles = new PgRoleRepository(tables);
  const accessParts = {
    // Roles, memberships and invites: the business's trail.
    audit: accessAudit,
    users,
    roles,
    memberships,
    directory: membershipDirectory,
    unitOfWork: accessUnitOfWork,
    entitlements,
    clock,
    newId,
  };
  const access = createAccess({
    ...accessParts,
    memberSessions: strongFactors,
  });

  const businessRows = new PgBusinessRepository(tables);
  const tenancyUnitOfWork = createPgTenancyUnitOfWork(database);
  const businessOnRecord: Core['businessOnRecord'] = async (scope) => {
    // Row-level security shows the business only under its own tenant.
    const found = await tenancyUnitOfWork.tenant(scope, () =>
      businessRows.find(),
    );
    if (!found) {
      throw new DomainError(
        TENANCY_ERRORS.BUSINESS_NOT_FOUND,
        'The business was not found.',
        { kind: 'not-found' },
      );
    }
  };
  const businessNames = createBusinessNames({
    businesses: businessRows,
    unitOfWork: tenancyUnitOfWork,
  });
  const legalChangeOf = createLegalChangePreview({
    businesses: businessRows,
    unitOfWork: tenancyUnitOfWork,
    packs,
  });
  /** A business the person has a line for, to look inside it. */
  const scopeFor = async (userId: string, businessId: string) => {
    const entry = await accessUnitOfWork.system(() =>
      membershipDirectory.find(userId, businessId),
    );
    return entry && { tenantId: entry.tenantId, businessId };
  };
  const stepUp = createActionStepUp({
    ...identityParts,
    authenticators,
    starts: new PgStepUpStartRepository(tables),
    lockouts: new PgStepUpLockoutRepository(tables),
    passkeys,
    fingerprint: options.identity.stepUp.fingerprint,
    tokens: options.identity.stepUp.tokens,
    rules: stepUpRulesOf(
      CORE_STEP_UP_ACTIONS,
      coreStepUpSummaries({
        passkeys: passkeyRows,
        unitOfWork: identityParts.unitOfWork,
        roleIn: async ({ userId, businessId, roleId }) => {
          const scope = await scopeFor(userId, businessId);
          if (!scope) return null;
          const role = await accessUnitOfWork.tenant(scope, () =>
            roles.findById(roleId),
          );
          return (
            role && { role, businessName: await businessNames.nameOf(scope) }
          );
        },
        periodIn: async ({ userId, businessId, periodId }) => {
          const scope = await scopeFor(userId, businessId);
          if (!scope) return null;
          const period = (
            await ledgerUnitOfWork.tenant(scope, () => ledgerRows.listPeriods())
          ).find(({ id }) => id === periodId);
          const month = (locale: string): string =>
            new Intl.DateTimeFormat(locale, {
              month: 'long',
              year: 'numeric',
              timeZone: 'UTC',
            }).format(new Date(`${period?.startDate}T00:00:00Z`));
          return {
            businessName: await businessNames.nameOf(scope),
            // A period is a calendar month (ADR 0029).
            month: period ? { en: month('en-GB'), fr: month('fr-FR') } : null,
          };
        },
        subscriptionIn: async ({ userId, businessId }) => {
          const scope = await scopeFor(userId, businessId);
          if (!scope) return null;
          const { unitOfWork, subscriptions, profiles } = parts.billing;
          const { held, timeZone } = await unitOfWork.tenant(
            scope,
            async () => ({
              held: await subscriptions.getSubscription(),
              timeZone: (await profiles.profileOf(scope))?.timeZone,
            }),
          );
          const until = held?.subscription.period?.endsAt ?? held?.trialEndsAt;
          const day = (locale: string): string =>
            new Intl.DateTimeFormat(locale, {
              dateStyle: 'long',
              timeZone,
            }).format(new Date(until ?? 0));
          return {
            businessName: await businessNames.nameOf(scope),
            // As its own people read the date. Null once it has passed.
            runsUntil:
              until && until > now.now()
                ? { en: day('en-GB'), fr: day('fr-FR') }
                : null,
          };
        },
        legalChangeIn: async ({ userId, businessId, changes }) => {
          const scope = await scopeFor(userId, businessId);
          return scope && legalChangeOf(scope, changes);
        },
        memberIn: async ({ userId, businessId, memberId }) => {
          const scope = await scopeFor(userId, businessId);
          if (!scope) return null;
          const found = await accessUnitOfWork.tenant(scope, async () => {
            const member = await memberships.findById(memberId);
            // One removed is no longer there, as the routes say.
            if (!member || member.status === 'removed') return null;
            return {
              userId: member.userId,
              role: await roles.findById(member.roleId),
            };
          });
          if (!found) return null;
          const person = await accessUnitOfWork.system(() =>
            users.findById(found.userId),
          );
          return {
            name: person?.name ?? null,
            role: found.role,
            businessName: await businessNames.nameOf(scope),
          };
        },
      }),
    ),
    businessTrail: {
      record: async ({ userId, businessId, event }) => {
        const scope = await scopeFor(userId, businessId);
        if (!scope) return;
        await accessUnitOfWork.tenant(scope, () =>
          accessAudit.record(scope, event),
        );
      },
    },
    permissionsIn: async ({ userId, businessId }) => {
      try {
        return (await access.authorize({ userId, businessId })).permissions;
      } catch (error) {
        if (isDomainError(error)) return null;
        throw error;
      }
    },
  });

  // Tenancy, and what it answers the others.
  const tenancyAudit = createTenancyAudit(businessTrail);
  const branches = new PgBranchRepository(tables);
  const warehouses = new PgWarehouseRepository(tables);
  const locations = createLocations({
    businesses: businessRows,
    branches,
    warehouses,
    unitOfWork: tenancyUnitOfWork,
    audit: tenancyAudit,
    clock,
    newId,
  });
  const registrationIndex = new PgRegistrationIndex(
    tables,
    options.registrationIndexKey,
  );
  const businesses = createBusinesses({
    tenants: new PgTenantRepository(tables),
    businesses: businessRows,
    branches,
    unitOfWork: tenancyUnitOfWork,
    packs,
    access,
    audit: tenancyAudit,
    registrationIndex,
    clock,
    newId,
  });
  const registrationReview = createRegistrationReview({
    businesses: businessRows,
    index: registrationIndex,
    unitOfWork: tenancyUnitOfWork,
    packs,
  });
  const indexEveryRegistration: Core['indexEveryRegistration'] = async () => {
    let indexed = 0;
    let missing = 0;
    let afterBusinessId: string | null = null;
    for (;;) {
      const after: string | null = afterBusinessId;
      const page: { tenantId: string; businessId: string }[] =
        await accessUnitOfWork.system(() =>
          membershipDirectory.listBusinesses({
            afterBusinessId: after,
            limit: 100,
          }),
        );
      for (const scope of page) {
        if (await registrationReview.indexRegistration(scope)) indexed += 1;
        else missing += 1;
      }
      const last = page.at(-1);
      if (!last || page.length < 100) return { indexed, missing };
      afterBusinessId = last.businessId;
    }
  };
  const details = createDetails({
    settings: createSettings({
      businesses: businessRows,
      branches,
      settings: new PgSettingsRepository(tables, newId),
      unitOfWork: tenancyUnitOfWork,
      audit: tenancyAudit,
    }),
    packs,
  });
  const gate = createBusinessGate({ businesses: businessRows, branches });

  // Tier 2 recovery (ADR 0087, ADR 0090): tenancy says who owns an open
  // business, and the messenger tells every phone number and email.
  const { warn } = options.identity;
  const recovery = createRecovery({
    ...identityParts,
    recoveries: new PgRecoveryRepository(tables),
    authenticators: authenticatorRows,
    backupCodes: backupCodeRows,
    passkeys: passkeyRows,
    tokenCodec,
    ownership: createBusinessOwnership({
      tenants: new PgTenantRepository(tables),
      unitOfWork: tenancyUnitOfWork,
    }),
    notices: createMessengerRecoveryNotices({
      messenger: identityParts.messenger,
      appName: options.identity.appName,
      cancelLink: options.identity.recoveryLink,
      onUndelivered: (undelivered) =>
        warn('recovery notice not delivered', { ...undelivered }),
    }),
    alerts: createLogSecurityAlerts(warn),
  });
  recoveryOnceMade = recovery;
  // Adding or changing a phone number or email (ADR 0092): the old one and
  // the other one are told, with a link that cancels.
  const identifierChanges = createIdentifierChanges({
    ...identityParts,
    changes: identityParts.identifierChanges,
    tokenCodec,
    notices: createMessengerIdentifierChangeNotices({
      messenger: identityParts.messenger,
      appName: options.identity.appName,
      cancelLink: options.identity.identifierChangeLink,
      onUndelivered: (undelivered) =>
        warn('identifier change notice not delivered', { ...undelivered }),
    }),
    alerts: createLogSecurityAlerts(warn),
  });
  const business = createBusinessProfiles({ businesses: businessRows, packs });
  // Today is each business's own, in its time zone (ADR 0059).
  const today = createBusinessToday({ businesses: businessRows, clock });

  // The chart of accounts and the ledger.
  const accountRows = new PgAccountRepository(tables);
  const ledgerRows = new PgLedgerRepository(tables, newId);
  const ledgerUnitOfWork = createPgLedgerUnitOfWork(database);
  const chartReader = createChartReader(accountRows);
  const ledgerProfiles = createPackLedgerProfiles({ business, packs });
  // Every journal, whichever service posts it, is announced (ADR 0113).
  const journalEvents = createJournalEvents({ tables, clock });
  const chart = createChartOfAccounts({
    accounts: accountRows,
    ledger: createAccountLedger({
      ledger: ledgerRows,
      chart: chartReader,
      profiles: ledgerProfiles,
      newId,
      today,
      events: journalEvents,
    }),
    profiles: createPackChartProfiles({
      business,
      packs,
      // Asked inside the chart's unit of work, which says which business.
      enabledProducts: () => {
        const { tenantId, businessId } = requireTenantContext();
        return entitlements.enabledProducts({ tenantId, businessId });
      },
    }),
    gate,
    unitOfWork: createPgAccountsUnitOfWork(database),
    newId,
    audit: createAccountsAudit(businessTrail),
  });
  // Contacts (ADR 0033): the collective accounts they choose are the ledger's too.
  const contactRows = new PgContactRepository(tables, newId);
  const ledgerParts = {
    collectives: createContactCollectives(contactRows),
    ledger: ledgerRows,
    chart: chartReader,
    profiles: ledgerProfiles,
    gate,
    unitOfWork: ledgerUnitOfWork,
    newId,
    today,
    audit: createLedgerAudit(businessTrail),
    events: journalEvents,
  };
  const ledger = createLedger(ledgerParts);
  const openingBalances = createOpeningBalances(ledgerParts);
  const startingMoney = createStartingMoney(ledgerParts);
  const reports = createLedgerReports(ledgerParts);
  const contacts = createContacts({
    contacts: contactRows,
    profiles: createPackContactProfiles({ business, packs }),
    chart: createChartContacts(chartReader),
    usage: createNoContactUsage(),
    gate,
    unitOfWork: createPgContactsUnitOfWork(database),
    numbering: 'assign',
    audit: createContactsAudit(businessTrail),
    ledger: createContactLedger({
      ledger: ledgerRows,
      chart: chartReader,
      profiles: ledgerProfiles,
      newId,
      today,
      events: journalEvents,
    }),
  });

  // The catalog (ADR 0036 to 0039, ADR 0109, ADR 0110).
  const catalog = createCatalog({
    catalog: new PgCatalogRepository(tables, newId),
    usage: createNoCatalogUsage(),
    gate,
    unitOfWork: createPgCatalogUnitOfWork(database),
    audit: createCatalogAudit(businessTrail),
    profiles: createPackCatalogProfiles({ business, packs }),
    newId,
  });

  // Documents (ADR 0040, ADR 0041, ADR 0111): numbering and style. Sharing
  // and sending wait for the products' documents.
  const documentsUnitOfWork = createPgDocumentsUnitOfWork(database);
  const documentsAudit = createDocumentsAudit(businessTrail);
  const numberingProfiles = createPackNumberingProfiles({
    business,
    packs,
    branches,
  });
  const numbering = createNumbering({
    numbering: new PgNumberingRepository(tables, newId),
    profiles: numberingProfiles,
    gate,
    unitOfWork: documentsUnitOfWork,
    newId,
    audit: documentsAudit,
  });
  const fileRecords = new PgFileRecords(tables.files);
  const layouts = createLayouts({
    styles: new PgDocumentStyleRepository(tables, newId),
    profiles: createPackLayoutProfiles({
      business,
      packs,
      files: fileRecords,
    }),
    gate,
    unitOfWork: documentsUnitOfWork,
    audit: documentsAudit,
  });
  // Files (ADR 0112): read through what owns them.
  const files = createFileAccess({
    storage: options.files?.storage ?? null,
    createHasher:
      options.files?.createHasher ??
      (() => {
        throw new Error('Core has no object store.');
      }),
    records: fileRecords,
    cleanups: new PgFileCleanups(tables.fileCleanups, database),
    unitOfWork: createPgFilesUnitOfWork(database),
    clock,
    newId,
    layouts,
    contacts,
  });
  const documents = {
    numbering,
    layouts,
    settings: createDocumentSettings({
      numbering,
      layouts,
      renderer: options.pdfRenderer ?? createNoPdfRenderer(),
      numberingProfiles,
      unitOfWork: documentsUnitOfWork,
      business,
      packs,
      today,
      logoDataUrl: files.logoDataUrl,
      stampDataUrl: files.stampDataUrl,
      // The branch's details, each unset one the business's (ADR 0115).
      sellerDetails: async (input) => {
        const { values } = await details.viewDetails(input);
        return {
          address: values.address,
          phone: values.phone,
          email: values.email,
          website: values.website,
        };
      },
    }),
  };

  // Reading the trails (ADR 0108). Writing them is each service's own.
  const audit = createAuditTrails({
    business: businessTrail,
    account: accountTrail,
    gate,
    unitOfWork: createPgAuditTrailsUnitOfWork(database),
  });

  // Billing, with entitlements behind its ports (assemble-billing.ts).
  const { billing, charging, changes, taxStandings, usage, parts } =
    assembleBilling({
      database,
      tables,
      packs,
      clock,
      newId,
      billingSettings: options.billingSettings,
      entitlements,
      trails,
    });

  const invites = createInvites({
    ...accessParts,
    invites: new PgInviteRepository(tables),
    inviteTokens: new PgInviteTokenDirectory(tables),
    tokenCodec,
    messenger: identityParts.messenger,
    businesses: businessNames,
    appName: options.identity.appName,
    inviteLink: options.identity.inviteLink,
  });

  // HK's staff (ADR 0120): identity's pieces, staff's own tables, and the
  // platform trail. Authenticator secrets are sealed with identity's key.
  const staff = createStaff({
    ...createPgStaffStore(tables, database),
    trail: auditPlatformTrail(trails.platform),
    passwordHasher: identityParts.passwordHasher,
    totp: createTotpEngine(),
    secretBox: options.identity.authenticatorSecrets,
    tokens: tokenCodec,
    otpCodec: identityParts.otpCodec,
    makeBackupCode: secureBackupCodeMaker,
    clock,
    newId,
    issuer: `${options.identity.appName} staff`,
    // The invitation's link goes only by email, to the person invited.
    messenger: identityParts.messenger,
    inviteLink: options.identity.staffInviteLink,
    appName: options.identity.appName,
  });

  const onboarding = createOnboarding({
    security: strongFactors,
    access,
    businesses,
    chart,
    ledger,
    billing,
    clock: now,
  });

  return {
    businessOnRecord,
    accounts,
    sessions,
    access,
    invites,
    passkeys,
    stepUp,
    authenticators,
    recovery,
    identifierChanges,
    businesses,
    countries: countryRequirements(packs),
    locations,
    details,
    chart,
    ledger,
    openingBalances,
    startingMoney,
    reports,
    contacts,
    catalog,
    documents,
    files,
    audit,
    entitlements,
    billing,
    charging,
    subscriptionChanges: changes,
    taxStandings,
    registrationReview,
    indexEveryRegistration,
    usage,
    onboarding,
    staff,
    parts,
  };
};
