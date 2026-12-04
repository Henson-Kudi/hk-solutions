import { CORE_PUBLIC_PREFIXES } from '@hk/contracts/core-api';
import {
  PRODUCT_KEYS,
  type ProductManifest,
} from '@hk/contracts/product-manifest';
import {
  API_PREFIX,
  coreRoutes,
  createRouteTable,
  defaultPrefix,
  productRoutes,
  type Route,
} from './route-table';

const sales: Route = { prefix: '/sales', service: 'sales', product: 'sales' };
const salesReports: Route = {
  prefix: '/sales/reports',
  service: 'reporting',
  product: 'sales',
};
const businesses: Route = {
  prefix: '/businesses',
  service: 'core',
  product: 'core',
};

/** As much of a manifest as the route table reads. */
const manifest = (
  key: ProductManifest['key'],
  publicRoutes: string[],
): ProductManifest => ({ key, publicRoutes }) as unknown as ProductManifest;

describe('the version every public URL starts with', () => {
  it('is /v1', () => {
    // Phones and desktops in the field keep calling it: it does not change.
    expect(API_PREFIX).toBe('/v1');
  });
});

describe('finding the service a URL goes to', () => {
  const table = createRouteTable([sales, businesses]);

  it('finds the service that owns the prefix, and the path it is asked for', () => {
    expect(table.match('/v1/sales/invoices/42')).toEqual({
      route: sales,
      upstreamPath: '/sales/invoices/42',
    });
    expect(table.match('/v1/businesses')).toEqual({
      route: businesses,
      upstreamPath: '/businesses',
    });
  });

  it('takes a prefix as whole segments: /sales does not own /salesforce', () => {
    expect(table.match('/v1/salesforce')).toBeUndefined();
    expect(table.match('/v1/sales-old/invoices')).toBeUndefined();
    expect(table.match('/v1/sales')).toBeDefined();
    expect(table.match('/v1/sales/')).toBeDefined();
  });

  it('gives the longest prefix the request', () => {
    const both = createRouteTable([sales, salesReports]);

    expect(both.match('/v1/sales/reports/aged')?.route).toBe(salesReports);
    expect(both.match('/v1/sales/reports')?.route).toBe(salesReports);
    expect(both.match('/v1/sales/reporting')?.route).toBe(sales);
    expect(both.match('/v1/sales/invoices')?.route).toBe(sales);
    // Whatever order they were given in.
    expect(
      createRouteTable([salesReports, sales]).match('/v1/sales/reports/aged')
        ?.route,
    ).toBe(salesReports);
  });

  it.each([
    ['a URL without the version', '/sales/invoices'],
    ['another version', '/v2/sales/invoices'],
    ['the version alone', '/v1'],
    ['the version and a slash', '/v1/'],
    ['a prefix nobody owns', '/v1/astrology/charts'],
    ['the version later in the path', '/x/v1/sales'],
    ['a version that only starts the same', '/v10/sales'],
    ['health, which is not for the outside', '/health/ready'],
    ['an empty path', ''],
  ])('finds no route for %s', (_case, path) => {
    expect(table.match(path)).toBeUndefined();
  });

  it.each([
    ['a segment that climbs', '/v1/sales/../businesses'],
    ['a climb at the end', '/v1/sales/..'],
    ['a segment that stands still', '/v1/sales/./invoices'],
    ['an empty segment', '/v1/sales//invoices'],
    ['an empty segment before the prefix', '/v1//sales'],
    ['a backslash', '/v1/sales/a\\b'],
    ['a backslash where a slash would climb', '/v1/sales/..\\businesses'],
    ['an encoded slash', '/v1/sales%2Finvoices'],
    ['an encoded slash in lower case', '/v1/sales/a%2fb'],
    ['an encoded backslash', '/v1/sales/a%5Cb'],
    ['an encoded dot', '/v1/sales/%2e%2e/businesses'],
  ])(
    'finds no route for a path with %s: the service might read it differently',
    (_case, path) => {
      expect(table.match(path)).toBeUndefined();
    },
  );

  it('leaves dots inside a name alone', () => {
    expect(table.match('/v1/sales/exports/2026.csv')?.upstreamPath).toBe(
      '/sales/exports/2026.csv',
    );
    expect(table.match('/v1/sales/..hidden')).toBeDefined();
  });

  it('is case-sensitive, as paths are', () => {
    expect(table.match('/v1/Sales/invoices')).toBeUndefined();
    expect(table.match('/V1/sales/invoices')).toBeUndefined();
  });
});

describe('making the table', () => {
  it.each(['sales', '/Sales', '/sales/', '/sales/:id', '/', '', '/sa les'])(
    'refuses the prefix %j',
    (prefix) => {
      expect(() => createRouteTable([{ ...sales, prefix }])).toThrow(
        /not of the form/,
      );
    },
  );

  it('refuses two routes with the same prefix', () => {
    expect(() =>
      createRouteTable([sales, { ...sales, service: 'another' }]),
    ).toThrow(/Two routes claim/);
  });

  it('can be empty', () => {
    expect(createRouteTable([]).match('/v1/sales')).toBeUndefined();
  });
});

describe('the routes of the products', () => {
  it('knows every product by its key when it has no manifest yet', () => {
    // So a business without the product is told so, not "no such address".
    const routes = productRoutes();

    expect(routes).toHaveLength(PRODUCT_KEYS.length);
    for (const key of PRODUCT_KEYS) {
      expect(routes).toContainEqual({
        prefix: defaultPrefix(key),
        service: key,
        product: key,
      });
    }
    expect(routes).toContainEqual({
      prefix: '/sales',
      service: 'sales',
      product: 'sales',
    });
  });

  it('writes a key with an underscore as a URL does, with a dash', () => {
    // A prefix has no underscore (the manifest's own rule).
    expect(defaultPrefix('multi_business')).toBe('/multi-business');
    expect(defaultPrefix('sales')).toBe('/sales');
    expect(productRoutes()).toContainEqual({
      prefix: '/multi-business',
      service: 'multi_business',
      product: 'multi_business',
    });
  });

  it('takes the prefixes of a manifest, in place of the key', () => {
    const routes = productRoutes([
      manifest('storefront', ['/shops', '/shop-orders']),
    ]);

    expect(routes.filter((route) => route.product === 'storefront')).toEqual([
      { prefix: '/shops', service: 'storefront', product: 'storefront' },
      { prefix: '/shop-orders', service: 'storefront', product: 'storefront' },
    ]);
    // The others are as before.
    expect(routes).toContainEqual({
      prefix: '/sales',
      service: 'sales',
      product: 'sales',
    });
  });

  it('gives a product whose manifest has no public route none', () => {
    const routes = productRoutes([manifest('tax', [])]);

    expect(routes.some((route) => route.product === 'tax')).toBe(false);
  });

  it('makes a table: no two products claim the same prefix', () => {
    expect(() => createRouteTable(productRoutes())).not.toThrow();
    expect(() =>
      createRouteTable(productRoutes([manifest('pos', ['/sales'])])),
    ).toThrow(/Two routes claim the prefix "\/sales"/);
  });
});

describe("core's own routes", () => {
  it('go to core, for any business whatever its products', () => {
    expect(coreRoutes(['/businesses', '/me'])).toEqual([
      { prefix: '/businesses', service: 'core', product: 'core' },
      { prefix: '/me', service: 'core', product: 'core' },
    ]);
  });

  it('are those the contract lists', () => {
    expect(coreRoutes()).toEqual(coreRoutes(CORE_PUBLIC_PREFIXES));
  });

  it('claim no prefix a product has', () => {
    expect(() =>
      createRouteTable([...coreRoutes(), ...productRoutes()]),
    ).not.toThrow();
    expect(() =>
      createRouteTable([...coreRoutes(['/sales']), ...productRoutes()]),
    ).toThrow(/Two routes claim/);
  });
});
