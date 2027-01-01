import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';
import { defaultCountry } from '../app/countries';
import { entitlement } from '../testing';
import { resolveBranch } from './choices';
import { initialsOf } from './choose-business';
import { sectionsFor } from './sections';

const keys = (sections: readonly { key: string }[]) =>
  sections.map((section) => section.key);

describe('the menu’s sections', () => {
  it('shows the owner all of them, locked where the plan lacks the product', () => {
    const sections = sectionsFor({ isOwner: true, permissions: [] }, [
      entitlement('core'),
      entitlement('sales', 'ACTIVE'),
      entitlement('tax', 'READ_ONLY'),
      entitlement('banking', 'ARCHIVED'),
    ]);
    expect(keys(sections)).toEqual([
      'sell',
      'sales',
      'purchases',
      'banking',
      'inventory',
      'contacts',
      'accounting',
      'reports',
      'tax',
    ]);
    const state = Object.fromEntries(
      sections.map((section) => [section.key, section.state]),
    );
    expect(state).toMatchObject({
      sales: 'open',
      tax: 'read_only',
      banking: 'locked',
      purchases: 'locked',
      // Core's are in every business.
      contacts: 'open',
      reports: 'open',
    });
  });

  it('shows anyone else the sections they hold a permission in', () => {
    const sections = sectionsFor(
      {
        isOwner: false,
        permissions: ['journals:view', 'reports:view', 'accounts:view'],
      },
      [entitlement('core'), entitlement('accounting')],
    );
    expect(keys(sections)).toEqual(['accounting', 'reports']);
  });

  it('shows nothing but Home to someone who holds nothing', () => {
    expect(
      sectionsFor({ isOwner: false, permissions: [] }, [entitlement('core')]),
    ).toEqual([]);
  });
});

describe('the branch worked in', () => {
  const ids = ['r1', 'r2'];

  it('is the remembered one while it is still theirs', () => {
    expect(resolveBranch('r2', ids, true)).toBe('r2');
    expect(resolveBranch('gone', ids, true)).toBeNull();
  });

  it('is their first branch when their role is held to some', () => {
    expect(resolveBranch(null, ids, false)).toBe('r1');
    expect(resolveBranch('gone', ids, false)).toBe('r1');
    expect(resolveBranch(null, [], false)).toBeNull();
  });
});

describe('a business’s mark', () => {
  it('takes the first and last words’ letters, or the first two', () => {
    expect(initialsOf('Boutique du Port')).toBe('BP');
    expect(initialsOf('  Atelier  ')).toBe('AT');
    expect(initialsOf('école nord')).toBe('ÉN');
  });
});

describe('the phone field’s first country', () => {
  it('is the browser’s when HK serves it, else the first served', () => {
    expect(defaultCountry(['fr-FR', 'ar-AE'])).toBe(aePack.code);
    expect(defaultCountry(['fr-CM'])).toBe(cmPack.code);
    expect(defaultCountry(['en-US', 'not a tag'])).toBe(cmPack.code);
    expect(defaultCountry([])).toBe(cmPack.code);
  });
});
