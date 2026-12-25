import { API_PREFIX, createPrefixTable } from './prefix-table';

describe('a table of prefixes', () => {
  const table = createPrefixTable([
    { prefix: '/staff', name: 'staff' },
    { prefix: '/staff/roles', name: 'roles' },
  ]);

  it('takes /v1 off, and finds the longest prefix by whole segments', () => {
    expect(API_PREFIX).toBe('/v1');
    expect(table.match('/v1/staff/roles/7')).toEqual({
      route: { prefix: '/staff/roles', name: 'roles' },
      upstreamPath: '/staff/roles/7',
    });
    expect(table.match('/v1/staff')?.route.name).toBe('staff');
    expect(table.match('/v1/staff/rolesx')?.route.name).toBe('staff');
    expect(table.match('/v1/staffer')).toBeUndefined();
    expect(table.match('/staff')).toBeUndefined();
    expect(table.routes.map((route) => route.name)).toEqual(['roles', 'staff']);
  });

  it('has no route for a path two programs could read two ways', () => {
    for (const path of [
      '/v1/staff/../core',
      '/v1/staff/./roles',
      '/v1/staff//roles',
      '/v1/staff\\roles',
      '/v1/staff%2froles',
      '/v1/staff%5Croles',
      '/v1/staff/%2e%2e/core',
    ]) {
      expect(table.match(path)).toBeUndefined();
    }
  });

  it('refuses a prefix that is not a path, or one claimed twice', () => {
    expect(() => createPrefixTable([{ prefix: 'staff' }])).toThrow(
      'not of the form /path',
    );
    expect(() => createPrefixTable([{ prefix: '/Staff' }])).toThrow(
      'not of the form /path',
    );
    expect(() =>
      createPrefixTable([{ prefix: '/staff' }, { prefix: '/staff' }]),
    ).toThrow('Two routes claim the prefix "/staff".');
  });
});
