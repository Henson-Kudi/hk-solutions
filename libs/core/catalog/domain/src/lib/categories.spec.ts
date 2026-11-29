import type { Result } from '@hk/platform/universal';
import {
  descendantsOf,
  judgeCategoryArchive,
  judgeCategoryDelete,
  judgeCategoryName,
  judgeCategoryRestore,
  judgeParent,
  parseCategoryFields,
  parseCategoryPatch,
  pathOf,
  type Category,
} from './categories';
import { CATALOG_ERRORS } from './errors';

/**
 * Categories. Cases ported from BizTrack's catalog-rules.test.ts and
 * categories.service.spec.ts, adapted where HK decided otherwise (ADR
 * 0036): no depth limit, and items may sit in any category, so BizTrack's
 * MAX_DEPTH_EXCEEDED, CATEGORY_NOT_LEAF, PARENT_HAS_PRODUCTS and
 * REPARENT_HAS_CHILDREN have no counterpart. Every name and id is invented.
 */

const reasonOf = (result: Result<unknown>): string =>
  result.ok
    ? 'accepted'
    : [
        result.error.code,
        result.error.details?.['field'],
        result.error.details?.['reason'],
      ]
        .filter(Boolean)
        .join(' ');

const category = (
  id: string,
  name: string,
  parentId: string | null,
  status: Category['status'] = 'ACTIVE',
): Category => ({ id, name, description: null, parentId, status, version: 1 });

/** Électronique > Téléphones > Smartphones > Android, and Boissons, archived. */
const tree = (): Category[] => [
  category('elec', 'Électronique', null),
  category('phones', 'Téléphones', 'elec'),
  category('smart', 'Smartphones', 'phones'),
  category('android', 'Android', 'smart'),
  category('drinks', 'Boissons', null, 'ARCHIVED'),
];

describe('a new category', () => {
  it('is trimmed, and sits at the top unless given a parent', () => {
    expect(
      parseCategoryFields({ name: '  Riz   local ', description: ' Le bon ' }),
    ).toEqual({
      ok: true,
      value: { name: 'Riz local', description: 'Le bon', parentId: null },
    });
    expect(
      parseCategoryFields({ name: 'Riz', parentId: 'cereals' }),
    ).toMatchObject({
      ok: true,
      value: { parentId: 'cereals', description: null },
    });
  });

  it.each([
    ['no name', {}, 'name required'],
    ['a name of 101 characters', { name: 'x'.repeat(101) }, 'name too_long'],
    [
      'a description of 1001 characters',
      { name: 'Riz', description: 'x'.repeat(1001) },
      'description too_long',
    ],
    [
      'a parent that is not an id',
      { name: 'Riz', parentId: 12 },
      'parentId invalid',
    ],
    ['an empty parent', { name: 'Riz', parentId: '' }, 'parentId invalid'],
  ])('is refused with %s', (_what, input, reason) => {
    expect(reasonOf(parseCategoryFields(input))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} ${reason}`,
    );
  });

  it('reads a change of name or description only', () => {
    expect(parseCategoryPatch({ name: ' Riz ', parentId: 'ignored' })).toEqual({
      ok: true,
      value: { name: 'Riz' },
    });
    expect(parseCategoryPatch({ description: '' })).toEqual({
      ok: true,
      value: { description: null },
    });
    expect(reasonOf(parseCategoryPatch('Riz'))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} changes invalid`,
    );
    expect(reasonOf(parseCategoryPatch({ name: ' ' }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} name required`,
    );
    expect(reasonOf(parseCategoryPatch({ description: 5 }))).toBe(
      `${CATALOG_ERRORS.FIELD_INVALID} description invalid`,
    );
  });
});

describe('where a category may sit', () => {
  it('at the top, or under any active category, at any depth', () => {
    expect(judgeParent(null, tree(), null).ok).toBe(true);
    // Four levels deep: BizTrack stopped at three.
    expect(judgeParent('android', tree(), null).ok).toBe(true);
  });

  // BizTrack: catalog-rules.test.ts, "parent missing → CATEGORY_PARENT_NOT_FOUND".
  it('not under a category that is not there, or is archived', () => {
    expect(reasonOf(judgeParent('nowhere', tree(), null))).toBe(
      CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
    );
    expect(reasonOf(judgeParent('drinks', tree(), null))).toBe(
      CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
    );
  });

  // BizTrack: catalog-rules.test.ts, "parent = itself → CATEGORY_PARENT_CYCLE".
  it('not under itself, nor under any of its sub-categories at any depth', () => {
    for (const parentId of ['phones', 'smart', 'android']) {
      expect(reasonOf(judgeParent(parentId, tree(), 'phones'))).toBe(
        CATALOG_ERRORS.CATEGORY_CYCLE,
      );
    }
  });

  it('under a cousin, or back at the top, once moved', () => {
    expect(judgeParent('elec', tree(), 'android').ok).toBe(true);
    expect(judgeParent(null, tree(), 'smart').ok).toBe(true);
  });

  it('knows every sub-category at every depth', () => {
    expect([...descendantsOf('elec', tree())].sort()).toEqual([
      'android',
      'phones',
      'smart',
    ]);
    expect(descendantsOf('android', tree()).size).toBe(0);
  });
});

describe('a category’s name', () => {
  it('is unique among the categories under the same parent, archived ones included', () => {
    expect(
      reasonOf(judgeCategoryName('téléphones', 'elec', tree(), null)),
    ).toBe(CATALOG_ERRORS.CATEGORY_NAME_TAKEN);
    expect(reasonOf(judgeCategoryName('BOISSONS', null, tree(), null))).toBe(
      CATALOG_ERRORS.CATEGORY_NAME_TAKEN,
    );
  });

  it('may repeat under another parent, and may stay its own', () => {
    expect(judgeCategoryName('Téléphones', null, tree(), null).ok).toBe(true);
    expect(judgeCategoryName('TÉLÉPHONES', 'elec', tree(), 'phones').ok).toBe(
      true,
    );
  });
});

describe('archiving, restoring and deleting a category', () => {
  it('archives only once none of its sub-categories is still active', () => {
    const all = tree();
    expect(reasonOf(judgeCategoryArchive(all[1] as Category, all))).toBe(
      CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
    );
    expect(judgeCategoryArchive(all[3] as Category, all).ok).toBe(true);
    const childArchived = all.map((each) =>
      each.id === 'android' ? { ...each, status: 'ARCHIVED' as const } : each,
    );
    expect(
      judgeCategoryArchive(childArchived[2] as Category, childArchived).ok,
    ).toBe(true);
  });

  it('restores only under an active parent', () => {
    const all = [...tree(), category('juice', 'Jus', 'drinks', 'ARCHIVED')];
    expect(reasonOf(judgeCategoryRestore(all[5] as Category, all))).toBe(
      CATALOG_ERRORS.CATEGORY_PARENT_INVALID,
    );
    expect(judgeCategoryRestore(all[4] as Category, all).ok).toBe(true);
  });

  // BizTrack: catalog-rules.test.ts, "delete with children / with products / empty".
  it('deletes only a category with no sub-categories, archived ones included, that nothing used', () => {
    const all = [...tree(), category('old', 'Ancien', 'android', 'ARCHIVED')];
    expect(reasonOf(judgeCategoryDelete(all[3] as Category, all, false))).toBe(
      CATALOG_ERRORS.CATEGORY_HAS_CHILDREN,
    );
    expect(reasonOf(judgeCategoryDelete(all[5] as Category, all, true))).toBe(
      CATALOG_ERRORS.CATEGORY_IN_USE,
    );
    expect(judgeCategoryDelete(all[5] as Category, all, false)).toEqual({
      ok: true,
      value: true,
    });
  });
});

describe('a category’s path', () => {
  it('runs from the top, by name', () => {
    expect(pathOf('android', tree())).toEqual([
      'Électronique',
      'Téléphones',
      'Smartphones',
      'Android',
    ]);
    expect(pathOf('drinks', tree())).toEqual(['Boissons']);
    expect(pathOf('nowhere', tree())).toEqual([]);
  });

  it('stops rather than loops on a broken tree', () => {
    const loop = [category('a', 'A', 'b'), category('b', 'B', 'a')];
    expect(pathOf('a', loop)).toEqual(['B', 'A']);
  });
});
