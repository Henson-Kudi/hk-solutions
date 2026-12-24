import { ALL_PERMISSIONS } from './permissions';
import {
  PLATFORM_PERMISSIONS,
  isPlatformPermission,
} from './platform-permissions';

describe('the platform permissions (ADR 0120)', () => {
  it('are all written platform:<area>.<action>, once each', () => {
    for (const permission of PLATFORM_PERMISSIONS) {
      expect(permission).toMatch(/^platform:[a-z_]+\.[a-z_]+$/);
    }
    expect(new Set(PLATFORM_PERMISSIONS).size).toBe(
      PLATFORM_PERMISSIONS.length,
    );
  });

  it('are never a business’s, nor a business’s one of them', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(isPlatformPermission(permission)).toBe(false);
    }
    expect(isPlatformPermission('invoices:issue')).toBe(false);
    expect(isPlatformPermission('platform:staff.manage')).toBe(true);
    expect(isPlatformPermission(42)).toBe(false);
  });
});
