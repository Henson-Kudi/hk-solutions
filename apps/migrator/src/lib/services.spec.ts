import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '@hk/platform/config';
import {
  findServices,
  inMigrationOrder,
  selectServices,
  serviceAt,
} from './services';

// By its path, not through @hk/core/schema: the migrator carries no code of
// a service, and what a spec imports ends up in the image's package list.
const CORE_MIGRATIONS = join(
  __dirname,
  '../../../../libs/core/schema/src/migrations',
);

describe('a service the migrator can migrate', () => {
  it('has the schema of its name, owned by hk_<name>_owner', () => {
    const sales = serviceAt('sales', '/somewhere/sales');

    expect(sales.name).toBe('sales');
    expect(sales.schema).toBe('sales');
    expect(sales.ownerRole).toBe('hk_sales_owner');
  });

  it("loads core's migrations from where core keeps them", async () => {
    const core = serviceAt('core', CORE_MIGRATIONS);

    const migrations = await core.load();
    expect(migrations[0]?.name).toBe('0001_initial');
    expect(migrations[0]?.sql).toContain('CREATE TABLE');
  });
});

describe('the order services are migrated in', () => {
  it('is core first, then the rest by name', () => {
    // A folder is read in whatever order the file system gives.
    expect(inMigrationOrder(['sales', 'inventory', 'core', 'banking'])).toEqual(
      ['core', 'banking', 'inventory', 'sales'],
    );
    expect(inMigrationOrder(['pos', 'core', 'accounting'])).toEqual([
      'core',
      'accounting',
      'pos',
    ]);
  });

  it('is by name when core is not among them', () => {
    expect(inMigrationOrder(['sales', 'banking'])).toEqual([
      'banking',
      'sales',
    ]);
  });
});

describe('finding the services', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hk-migrator-spec-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const folder = async (name: string, ...files: string[]): Promise<void> => {
    await mkdir(join(root, name));
    for (const file of files) {
      await writeFile(join(root, name, file), 'select 1;');
    }
  };

  it('takes each folder as a service, core first and the rest by name', async () => {
    await folder('sales');
    await folder('inventory');
    await folder('core');
    await folder('banking');

    const found = await findServices(root);

    expect(found.map((service) => service.name)).toEqual([
      'core',
      'banking',
      'inventory',
      'sales',
    ]);
  });

  it('loads a service from its own folder', async () => {
    await folder('core', '0001_first.sql');
    await folder('sales', '0001_start.sql', '0002_more.sql');

    const [core, sales] = await findServices(root);

    expect((await core?.load())?.map(({ name }) => name)).toEqual([
      '0001_first',
    ]);
    expect((await sales?.load())?.map(({ name }) => name)).toEqual([
      '0001_start',
      '0002_more',
    ]);
  });

  it('leaves alone a file, and a folder whose name could not be a schema', async () => {
    await folder('core');
    await folder('Sales');
    await folder('pos-v2');
    await folder('9lives');
    await folder('core.old');
    await folder('a b');
    await folder("x'; drop schema core; --");
    await writeFile(join(root, 'notes'), 'not a service');

    const found = await findServices(root);

    expect(found.map((service) => service.name)).toEqual(['core']);
  });

  it('finds none in an empty folder', async () => {
    expect(await findServices(root)).toEqual([]);
  });

  it('fails when the folder is not there', async () => {
    await expect(findServices(join(root, 'missing'))).rejects.toThrow(/ENOENT/);
  });
});

describe('choosing the services to migrate', () => {
  const available = ['core', 'inventory', 'sales'].map((name) =>
    serviceAt(name, `/somewhere/${name}`),
  );
  const names = (chosen: readonly { name: string }[]): string[] =>
    chosen.map((service) => service.name);

  it('keeps the order they are migrated in, whatever order they were named in', () => {
    expect(names(selectServices(available, ['sales', 'core']))).toEqual([
      'core',
      'sales',
    ]);
  });

  it('takes only those named', () => {
    expect(names(selectServices(available, ['inventory']))).toEqual([
      'inventory',
    ]);
  });

  it('takes a service named twice once', () => {
    expect(names(selectServices(available, ['core', 'core']))).toEqual([
      'core',
    ]);
  });

  it('refuses a name it has no migrations for, and says which it has', () => {
    let refused: unknown;
    try {
      selectServices(available, ['core', 'payroll']);
    } catch (error) {
      refused = error;
    }

    expect(refused).toBeInstanceOf(ConfigError);
    expect((refused as ConfigError).issues).toEqual([
      {
        key: 'HK_SERVICES',
        message:
          'names a service this migrator has no migrations for; it has: core, inventory, sales',
      },
    ]);
  });
});
