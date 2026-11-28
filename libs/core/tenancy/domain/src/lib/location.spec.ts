import { TENANCY_ERRORS } from './errors';
import {
  LOCATION_RULES,
  MAIN_BRANCH,
  judgeBranchArchive,
  locationNameKey,
  mayWorkInBranch,
  parseLocationCode,
  parseLocationName,
} from './location';

// Every name and id in this file is invented.

const codeOf = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? 'ok' : result.error?.code;

describe('location rules', () => {
  it('are the ones the ADR records', () => {
    expect(LOCATION_RULES).toEqual({
      nameMinLength: 2,
      nameMaxLength: 60,
      codeMinLength: 2,
      codeMaxLength: 8,
      maxBranchesPerBusiness: 50,
      maxWarehousesPerBusiness: 100,
    });
    expect(MAIN_BRANCH).toEqual({ name: 'Main', code: 'MAIN' });
  });

  it('give the main branch a name and a code that pass their own checks', () => {
    expect(parseLocationName(MAIN_BRANCH.name)).toEqual({
      ok: true,
      value: 'Main',
    });
    expect(parseLocationCode(MAIN_BRANCH.code)).toEqual({
      ok: true,
      value: 'MAIN',
    });
  });
});

describe('parseLocationName', () => {
  it('puts a name on one line with single spaces', () => {
    expect(parseLocationName('  Douala \n Akwa\t 2 ')).toEqual({
      ok: true,
      value: 'Douala Akwa 2',
    });
  });

  it('accepts 2 to 60 characters, counting characters and not bytes', () => {
    expect(parseLocationName('Bé').ok).toBe(true);
    expect(parseLocationName('é'.repeat(60)).ok).toBe(true);
    for (const name of ['', ' ', 'B', 'é'.repeat(61), 7, null, undefined]) {
      expect(codeOf(parseLocationName(name))).toBe(TENANCY_ERRORS.NAME_INVALID);
    }
  });
});

describe('parseLocationCode', () => {
  it('stores a code in capitals, without the spaces around it', () => {
    expect(parseLocationCode(' dla2 ')).toEqual({ ok: true, value: 'DLA2' });
    expect(parseLocationCode('A1')).toEqual({ ok: true, value: 'A1' });
    expect(parseLocationCode('ABCDEFGH')).toEqual({
      ok: true,
      value: 'ABCDEFGH',
    });
  });

  it('refuses anything but 2 to 8 plain letters and digits', () => {
    for (const code of [
      '',
      'A',
      'ABCDEFGHI',
      'DLA 2',
      'DLA-2',
      'DLA_2',
      'DLÀ',
      'دبي',
      '{BR}',
      '../X',
      7,
      null,
      undefined,
    ]) {
      expect(codeOf(parseLocationCode(code))).toBe(TENANCY_ERRORS.CODE_INVALID);
    }
  });
});

describe('locationNameKey', () => {
  it('treats two spellings of a name as one', () => {
    expect(locationNameKey(' Douala ')).toBe(locationNameKey('douala'));
    expect(locationNameKey('Douala')).not.toBe(locationNameKey('Douala 2'));
  });
});

describe('mayWorkInBranch', () => {
  it('lets a person limited to no list work anywhere', () => {
    expect(mayWorkInBranch(null, 'branch-1')).toBe(true);
    expect(mayWorkInBranch(undefined, 'branch-1')).toBe(true);
  });

  it('keeps a person limited to some branches to those', () => {
    expect(mayWorkInBranch(['branch-1', 'branch-2'], 'branch-2')).toBe(true);
    expect(mayWorkInBranch(['branch-1'], 'branch-2')).toBe(false);
    // An empty list is nowhere, not everywhere.
    expect(mayWorkInBranch([], 'branch-1')).toBe(false);
  });
});

describe('judgeBranchArchive', () => {
  it('never lets the main branch be archived', () => {
    expect(judgeBranchArchive({ isMain: true }, 0)).toEqual({
      allowed: false,
      reason: 'main',
    });
    // The main branch is refused for being the main branch, first.
    expect(judgeBranchArchive({ isMain: true }, 3)).toEqual({
      allowed: false,
      reason: 'main',
    });
  });

  it('keeps a branch open while it has warehouses that are', () => {
    expect(judgeBranchArchive({ isMain: false }, 1)).toEqual({
      allowed: false,
      reason: 'has_warehouses',
    });
  });

  it('lets any other branch be archived', () => {
    expect(judgeBranchArchive({ isMain: false }, 0)).toEqual({ allowed: true });
  });
});
