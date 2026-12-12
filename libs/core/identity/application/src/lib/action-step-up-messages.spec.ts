import type { Role } from '@hk/core/identity/domain';
import {
  coreStepUpSummaries,
  type MemberInBusiness,
  type LegalChangeInBusiness,
  type PeriodInBusiness,
  type SubscriptionInBusiness,
  type RoleInBusiness,
} from './action-step-up-messages';
import { createInMemoryIdentityStore } from './in-memory';

// Every name in this file is invented.

const USER = '018f0000-0000-7000-8000-00000000c001';
const BUSINESS = '018f0000-0000-7000-8000-00000000b001';
const ROLE: Role = {
  id: '018f0000-0000-7000-8000-00000000a001',
  key: 'cashier',
  name: 'Cashier',
  permissions: ['invoices:view', 'pos_sessions:refund'],
  requiresStrongFactor: false,
  version: 1,
};

/**
 * What a person reads before they confirm a change to a role (ADR 0086,
 * ADR 0096): everything the request will change, and nothing else.
 */
describe('the summary of a change to a role', () => {
  const asked: unknown[] = [];

  const summaryOf = (
    body: unknown,
    options: {
      locale?: 'en' | 'fr';
      found?: RoleInBusiness | null;
      businessId?: string | null;
    } = {},
  ): Promise<string> => {
    const store = createInMemoryIdentityStore();
    const summaries = coreStepUpSummaries({
      periodIn: async () => null,
      subscriptionIn: async () => null,
      legalChangeIn: async () => null,
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
      memberIn: async () => null,
      roleIn: async (input) => {
        asked.push(input);
        return options.found === undefined
          ? { role: ROLE, businessName: 'Ada Boutique' }
          : options.found;
      },
    });
    const summarize = summaries['core.roles.update'];
    if (!summarize) throw new Error('no summary is registered');
    return summarize({
      userId: USER,
      businessId:
        options.businessId === undefined ? BUSINESS : options.businessId,
      request: { params: { roleId: ROLE.id }, query: {}, body },
      locale: options.locale ?? 'en',
    });
  };

  beforeEach(() => {
    asked.length = 0;
  });

  it('says what is allowed and what no longer is, compared with now', async () => {
    const body = { permissions: ['invoices:view', 'roles:view'] };
    expect(await summaryOf(body)).toBe(
      'Change the role “Cashier” in Ada Boutique: allow roles:view; no longer allow pos_sessions:refund',
    );
    expect(await summaryOf(body, { locale: 'fr' })).toBe(
      'Modifier le rôle « Cashier » de Ada Boutique : autoriser roles:view ; ne plus autoriser pos_sessions:refund',
    );
    expect(asked[0]).toEqual({
      userId: USER,
      businessId: BUSINESS,
      roleId: ROLE.id,
    });
  });

  it('says it is renamed, and whether a strong factor is now required', async () => {
    const body = { name: '  Till  ', requiresStrongFactor: true };
    expect(await summaryOf(body)).toBe(
      'Change the role “Cashier” in Ada Boutique: rename it “Till”; require a passkey or the authenticator app',
    );
    expect(await summaryOf(body, { locale: 'fr' })).toBe(
      "Modifier le rôle « Cashier » de Ada Boutique : le renommer « Till » ; exiger une clé d'accès ou l'application d'authentification",
    );
    const marked = {
      role: { ...ROLE, requiresStrongFactor: true },
      businessName: 'Ada Boutique',
    };
    expect(
      await summaryOf({ requiresStrongFactor: false }, { found: marked }),
    ).toBe(
      'Change the role “Cashier” in Ada Boutique: no longer require a passkey or the authenticator app',
    );
  });

  it('says nothing of what stays as it is', async () => {
    expect(
      await summaryOf({
        name: ROLE.name,
        permissions: [...ROLE.permissions].reverse(),
        requiresStrongFactor: false,
      }),
    ).toBe('Change the role “Cashier” in Ada Boutique');
  });

  it('never repeats a permission that does not exist: it is the client’s text', async () => {
    const said = await summaryOf({
      permissions: [
        ...ROLE.permissions,
        'nothing to worry about',
        'roles:view',
      ],
    });
    expect(said).toContain('allow roles:view');
    expect(said).not.toContain('worry');
  });

  it('leaves the business out when its name is not known', async () => {
    expect(
      await summaryOf(
        { name: 'Till' },
        { found: { role: ROLE, businessName: null } },
      ),
    ).toBe('Change the role “Cashier”: rename it “Till”');
  });

  it('names no role that is not there', async () => {
    expect(await summaryOf({ name: 'Till' }, { found: null })).toBe(
      'Change a role of this business',
    );
    expect(
      await summaryOf({ name: 'Till' }, { found: null, locale: 'fr' }),
    ).toBe('Modifier un rôle de cette entreprise');
  });

  it('looks in no business when none is named', async () => {
    await summaryOf({ name: 'Till' }, { businessId: null });
    expect(asked).toEqual([]);
  });
});

describe('the summaries of changes to a member (ADR 0097)', () => {
  const MEMBER = '018f0000-0000-7000-8000-00000000d001';
  const CY: MemberInBusiness = {
    name: 'Cy Example',
    role: ROLE,
    businessName: 'Ada Boutique',
  };

  const say = (
    action: 'core.members.change_role' | 'core.members.remove',
    options: {
      locale?: 'en' | 'fr';
      member?: MemberInBusiness | null;
      next?: Role | null;
    } = {},
  ): Promise<string> => {
    const store = createInMemoryIdentityStore();
    const next =
      options.next === undefined
        ? { ...ROLE, id: 'next', name: 'Manager' }
        : options.next;
    const summarize = coreStepUpSummaries({
      periodIn: async () => null,
      subscriptionIn: async () => null,
      legalChangeIn: async () => null,
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
      memberIn: async ({ memberId, businessId }) =>
        memberId !== MEMBER || businessId !== BUSINESS
          ? null
          : options.member === undefined
            ? CY
            : options.member,
      roleIn: async ({ roleId }) =>
        next && roleId === next.id
          ? { role: next, businessName: 'Ada Boutique' }
          : null,
    })[action];
    if (!summarize) throw new Error('no summary is registered');
    return summarize({
      userId: USER,
      businessId: BUSINESS,
      request: {
        params: { memberId: MEMBER },
        query: {},
        body: action === 'core.members.remove' ? null : { roleId: 'next' },
      },
      locale: options.locale ?? 'en',
    });
  };

  it('name the person, both roles and the business', async () => {
    expect(await say('core.members.change_role')).toBe(
      'Change the role of Cy Example in Ada Boutique from “Cashier” to “Manager”: they will have to sign in again',
    );
    expect(await say('core.members.change_role', { locale: 'fr' })).toBe(
      'Changer le rôle de Cy Example dans Ada Boutique de « Cashier » à « Manager » : cette personne devra se reconnecter',
    );
    expect(await say('core.members.remove')).toBe(
      'Remove Cy Example (Cashier) from Ada Boutique: they will no longer have access to it',
    );
    expect(await say('core.members.remove', { locale: 'fr' })).toBe(
      'Retirer Cy Example (Cashier) de Ada Boutique : cette personne n’y aura plus accès',
    );
  });

  it('name nobody who is not there, nor a role that is not', async () => {
    for (const absent of [{ member: null }, { next: null }]) {
      expect(await say('core.members.change_role', absent)).toBe(
        'Change the role of a member of this business',
      );
    }
    expect(await say('core.members.remove', { member: null })).toBe(
      'Remove a member from this business: they will no longer have access to it',
    );
  });

  it('still say what they can when the account, its role or the name is gone', async () => {
    const member = { name: null, role: null, businessName: null };
    expect(await say('core.members.change_role', { member })).toBe(
      'Change the role of a member to “Manager”: they will have to sign in again',
    );
  });
});

describe('the summary of a change to the legal details of a business', () => {
  const say = (
    change: LegalChangeInBusiness | null,
    locale: 'en' | 'fr' = 'en',
    businessId: string | null = BUSINESS,
  ): Promise<string> | undefined => {
    const store = createInMemoryIdentityStore();
    return coreStepUpSummaries({
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
      roleIn: async () => null,
      memberIn: async () => null,
      periodIn: async () => null,
      subscriptionIn: async () => null,
      legalChangeIn: async () => change,
    })['core.business.change_legal_details']?.({
      userId: USER,
      businessId,
      request: { params: {}, query: {}, body: {} },
      locale,
    });
  };
  const all: LegalChangeInBusiness = {
    businessName: 'Ada Boutique',
    legalName: 'Ada SARL',
    legalForm: { en: 'Limited company', fr: 'Société' },
    registration: [
      { en: 'Tax id', fr: 'Identifiant fiscal' },
      { en: 'Register', fr: 'Registre' },
    ],
  };

  it('says each thing that changes, in both languages', async () => {
    expect(await say(all)).toBe(
      'Change the legal details of Ada Boutique: legal name “Ada SARL”; legal form “Limited company”; new values for Tax id, Register',
    );
    expect(await say(all, 'fr')).toBe(
      'Modifier les informations légales de Ada Boutique : raison sociale « Ada SARL » ; forme juridique « Société » ; nouvelles valeurs pour Identifiant fiscal, Registre',
    );
  });

  it('says a legal name is taken away, and nothing more than it knows', async () => {
    const business = { businessName: 'Ada Boutique', registration: [] };
    expect(await say({ ...business, legalName: null })).toBe(
      'Change the legal details of Ada Boutique: remove the legal name',
    );
    expect(await say(business)).toBe(
      'Change the legal details of Ada Boutique',
    );
    expect(await say(null)).toBe('Change the legal details of this business');
    expect(await say(all, 'en', null)).toBe(
      'Change the legal details of this business',
    );
  });
});

describe('the summary of cancelling a subscription', () => {
  const say = (
    held: SubscriptionInBusiness | null,
    locale: 'en' | 'fr',
    businessId: string | null = BUSINESS,
  ) => {
    const store = createInMemoryIdentityStore();
    return coreStepUpSummaries({
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
      roleIn: async () => null,
      memberIn: async () => null,
      legalChangeIn: async () => null,
      periodIn: async () => null,
      subscriptionIn: async () => held,
    })['core.billing.cancel_subscription']?.({
      userId: USER,
      businessId,
      request: { params: {}, query: {}, body: null },
      locale,
    });
  };
  const running: SubscriptionInBusiness = {
    businessName: 'Ada Boutique',
    runsUntil: { en: '14 May 2027', fr: '14 mai 2027' },
  };

  it('says until when it stays, in both languages', async () => {
    expect(await say(running, 'en')).toBe(
      'Cancel the subscription of Ada Boutique: it stays as it is until 14 May 2027, with no refund, and will not be renewed',
    );
    expect(await say(running, 'fr')).toBe(
      'Résilier l’abonnement de Ada Boutique : il reste tel quel jusqu’au 14 mai 2027, sans remboursement, et ne sera pas renouvelé',
    );
  });

  it('names no day once it has ended, and nothing it does not know', async () => {
    expect(await say({ ...running, runsUntil: null }, 'en')).toBe(
      'Cancel the subscription of Ada Boutique: it will not be renewed',
    );
    expect(await say(null, 'fr')).toBe(
      'Résilier l’abonnement de cette entreprise : il ne sera pas renouvelé',
    );
    expect(await say(running, 'en', null)).toBe(
      'Cancel the subscription of this business: it will not be renewed',
    );
  });
});

describe('the summary of reopening a period', () => {
  const say = (
    found: PeriodInBusiness | null,
    locale: 'en' | 'fr',
    to: 'OPEN' | 'SOFT_CLOSED',
  ) => {
    const store = createInMemoryIdentityStore();
    return coreStepUpSummaries({
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
      roleIn: async () => null,
      memberIn: async () => null,
      legalChangeIn: async () => null,
      subscriptionIn: async () => null,
      periodIn: async ({ periodId }) => (periodId === 'march' ? found : null),
    })['core.periods.reopen']?.({
      userId: USER,
      businessId: BUSINESS,
      request: { params: { periodId: 'march' }, query: {}, body: { to } },
      locale,
    });
  };
  const march: PeriodInBusiness = {
    businessName: 'Ada Boutique',
    month: { en: 'March 2026', fr: 'mars 2026' },
  };

  it('names the month, whose books, and for whom, in both languages', async () => {
    expect(await say(march, 'en', 'OPEN')).toBe(
      'Reopen March 2026 in the books of Ada Boutique to every posting: figures already reported can change',
    );
    expect(await say(march, 'fr', 'SOFT_CLOSED')).toBe(
      'Rouvrir mars 2026 dans les livres de Ada Boutique aux seuls comptables : des chiffres déjà communiqués peuvent changer',
    );
  });

  it('names nothing it does not know', async () => {
    expect(await say(null, 'en', 'SOFT_CLOSED')).toBe(
      'Reopen a closed period in the books of this business to accountants only: figures already reported can change',
    );
  });
});
