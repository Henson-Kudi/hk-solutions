import {
  AUDIT_ERRORS,
  accountAuditScope,
  insecureTestHash,
  type AuditScope,
} from '@hk/core/audit/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { DomainError, FixedClock, isDomainError } from '@hk/platform/universal';
import { createAuditLog, type AuditLog } from './audit-log';
import {
  AUDIT_TRAIL_USE_CASES,
  AUDIT_VIEW_PERMISSION,
  createAuditTrails,
  type AuditTrailActor,
  type AuditTrailsService,
} from './audit-trails';
import { InMemoryAuditStore } from './in-memory-audit-store';

const scopeA: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const scopeB: AuditScope = {
  tenantId: scopeA.tenantId,
  businessId: '018f0000-0000-7000-8000-00000000000c',
};
const ownerId = '018f0000-0000-7000-8000-0000000000aa';
const memberId = '018f0000-0000-7000-8000-0000000000bb';

const owner: AuditTrailActor = {
  userId: ownerId,
  isOwner: true,
  permissions: [],
};
const reader: AuditTrailActor = {
  userId: memberId,
  isOwner: false,
  permissions: [AUDIT_VIEW_PERMISSION],
};

const codeOfRejection = async (
  action: () => Promise<unknown>,
): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : String(error);
  }
  return 'nothing was thrown';
};

describe('audit trails', () => {
  let business: AuditLog;
  let account: AuditLog;
  let trails: AuditTrailsService;
  /** Which unit of work each read ran in, and for which business. */
  let units: string[];
  let gateRefuses: boolean;

  beforeEach(() => {
    const clock = new FixedClock('2026-12-16T09:00:00.000Z');
    const ids = sequentialIds(1);
    business = createAuditLog({
      store: new InMemoryAuditStore(),
      sha256: insecureTestHash,
      clock,
      newId: ids,
    });
    account = createAuditLog({
      store: new InMemoryAuditStore(),
      sha256: insecureTestHash,
      clock,
      newId: ids,
    });
    units = [];
    gateRefuses = false;
    trails = createAuditTrails({
      business,
      account,
      gate: {
        enter: async () => {
          if (gateRefuses) {
            throw new DomainError('TENANCY_BUSINESS_NOT_OPEN', 'Not open.', {
              kind: 'forbidden',
            });
          }
        },
      },
      unitOfWork: {
        tenant: (scope, action) => {
          units.push(`tenant:${scope.businessId}`);
          return action();
        },
        system: (action) => {
          units.push('system');
          return action();
        },
      },
    });
  });

  const fill = async (
    count: number,
    log = business,
    scope = scopeA,
  ): Promise<void> => {
    for (let n = 1; n <= count; n += 1) {
      await log.record(scope, {
        actor: { type: 'user', id: ownerId },
        action: 'update',
        entityType: 'core.contact',
        entityId: `contact-${n}`,
      });
    }
  };

  const sequences = (page: { events: { sequence: number }[] }) =>
    page.events.map((event) => event.sequence);

  it('declares that neither read runs offline', () => {
    for (const useCase of Object.values(AUDIT_TRAIL_USE_CASES)) {
      expect(useCase.offline).toBe(false);
    }
  });

  describe("a business's trail", () => {
    it('pages oldest first by default, saying where the next page starts', async () => {
      await fill(5);
      const first = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        limit: 2,
      });
      expect(sequences(first)).toEqual([1, 2]);
      expect(first.next).toBe(2);
      const second = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        limit: 2,
        after: 2,
      });
      expect(sequences(second)).toEqual([3, 4]);
      expect(second.next).toBe(4);
      const last = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        limit: 2,
        after: 4,
      });
      expect(sequences(last)).toEqual([5]);
      expect(last.next).toBeNull();
    });

    it('pages newest first when asked', async () => {
      await fill(5);
      const first = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        order: 'desc',
        limit: 2,
      });
      expect(sequences(first)).toEqual([5, 4]);
      expect(first.next).toBe(4);
      const second = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        order: 'desc',
        limit: 2,
        before: 4,
      });
      expect(sequences(second)).toEqual([3, 2]);
      const last = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        order: 'desc',
        limit: 2,
        before: 2,
      });
      expect(sequences(last)).toEqual([1]);
      expect(last.next).toBeNull();
    });

    it('says there is no next page when the last one is exactly full', async () => {
      await fill(4);
      const page = await trails.listBusiness({
        scope: scopeA,
        actor: owner,
        limit: 4,
      });
      expect(sequences(page)).toEqual([1, 2, 3, 4]);
      expect(page.next).toBeNull();
    });

    it('gives 50 by default', async () => {
      await fill(51);
      const page = await trails.listBusiness({ scope: scopeA, actor: owner });
      expect(page.events).toHaveLength(50);
      expect(page.next).toBe(50);
    });

    it('reads inside the business it is asked about, and shows only its events', async () => {
      await fill(2, business, scopeB);
      await fill(1);
      const page = await trails.listBusiness({ scope: scopeA, actor: owner });
      expect(page.events.map((event) => event.businessId)).toEqual([
        scopeA.businessId,
      ]);
      expect(units).toEqual([`tenant:${scopeA.businessId}`]);
    });

    it('lets someone with the permission read it', async () => {
      await fill(1);
      const page = await trails.listBusiness({ scope: scopeA, actor: reader });
      expect(page.events).toHaveLength(1);
    });

    it('refuses someone without the permission', async () => {
      expect(
        await codeOfRejection(() =>
          trails.listBusiness({
            scope: scopeA,
            actor: { ...reader, permissions: ['contacts:view'] },
          }),
        ),
      ).toBe(AUDIT_ERRORS.ACCESS_DENIED);
    });

    it('refuses someone limited to branches, even with the permission', async () => {
      expect(
        await codeOfRejection(() =>
          trails.listBusiness({
            scope: scopeA,
            actor: {
              ...reader,
              branchIds: ['018f0000-0000-7000-8000-0000000000cc'],
            },
          }),
        ),
      ).toBe(AUDIT_ERRORS.ACCESS_DENIED);
    });

    it('refuses whom the business gate refuses, owner or not', async () => {
      gateRefuses = true;
      expect(
        await codeOfRejection(() =>
          trails.listBusiness({ scope: scopeA, actor: owner }),
        ),
      ).toBe('TENANCY_BUSINESS_NOT_OPEN');
    });

    it.each([[0], [101], [1.5]])('refuses a limit of %j', async (limit) => {
      expect(
        await codeOfRejection(() =>
          trails.listBusiness({ scope: scopeA, actor: owner, limit }),
        ),
      ).toBe(AUDIT_ERRORS.EVENT_INVALID);
    });
  });

  describe("a person's own trail", () => {
    it('reads their account trail, outside any business', async () => {
      await fill(3, account, accountAuditScope(memberId));
      await fill(2, account, accountAuditScope(ownerId));
      const page = await trails.listMine({ userId: memberId, order: 'desc' });
      expect(sequences(page)).toEqual([3, 2, 1]);
      expect(page.events.every((event) => event.businessId === memberId)).toBe(
        true,
      );
      expect(units).toEqual(['system']);
    });

    it('never reads a business trail', async () => {
      await fill(3);
      const page = await trails.listMine({ userId: memberId });
      expect(page.events).toEqual([]);
    });
  });
});
