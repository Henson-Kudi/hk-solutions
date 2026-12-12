import type { Role } from '@hk/core/identity/domain';
import {
  coreStepUpSummaries,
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
      passkeys: store.passkeys,
      unitOfWork: store.unitOfWork,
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
