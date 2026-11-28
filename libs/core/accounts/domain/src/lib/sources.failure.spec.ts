import type { ChartTemplate } from '@hk/country-packs/kernel';
import { localizedText } from '@hk/platform/universal';
import {
  CHART_IMPORT_MAX_LENGTH,
  parseChartCsv,
  planChartImport,
  suggestRoleMapping,
  unmappedRoles,
  type ChartImportOptions,
} from './chart-import';
import { ACCOUNT_ERRORS } from './errors';
import {
  instantiateTemplate,
  missingRoles,
  proposeAccountsForRoles,
} from './template';
import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_CHART_TEMPLATE,
  TEST_CODE_PATTERN,
  countingIds,
  createTestChart,
  testChartWith,
} from './test-chart';

/**
 * FAILURE PATHS of where a chart comes from (plan section 8.2): a
 * country's template that breaks a rule, and a file a business imports
 * that cannot become a chart.
 *
 * FAILURE-PATH TESTS FOR A MONEY PATH (plan row 3.4). They were written
 * and reviewed before the implementation. Each is marked `it.failing`: Jest
 * reports it as passing only while its body fails, and fails the run if it
 * ever passes by accident. When the implementation lands, `it.failing`
 * becomes `it` and nothing else in a test changes. If a test looks wrong,
 * stop and raise it. Do not edit it to make the code pass.
 *
 * Every chart, file and id here is invented.
 */

const failureOf = (result: {
  ok: boolean;
  error?: { code: string; details: unknown };
}) => (result.ok ? null : result.error);

type TemplateAccount = ChartTemplate['accounts'][number];

/** The made-up template with its accounts changed. */
const templateWith = (
  change: (accounts: TemplateAccount[]) => TemplateAccount[],
): ChartTemplate => ({
  ...TEST_CHART_TEMPLATE,
  accounts: change([...TEST_CHART_TEMPLATE.accounts]),
});

const extra = (overrides: Partial<TemplateAccount>): TemplateAccount => ({
  code: '19',
  name: localizedText('Extra', 'Supplément'),
  type: 'ASSET',
  subtype: 'GENERAL',
  parentCode: '1',
  ...overrides,
});

describe('a chart from a template', () => {
  it.failing.each([
    [
      'two accounts with one code',
      templateWith((accounts) => [...accounts, extra({ code: '12' })]),
      'code_duplicate',
    ],
    [
      'a parent that is not in the template',
      templateWith((accounts) => [...accounts, extra({ parentCode: '9' })]),
      'parent_missing',
    ],
    [
      'a sub-account of another type than its parent',
      templateWith((accounts) => [...accounts, extra({ type: 'EXPENSE' })]),
      'type_differs_from_parent',
    ],
    [
      'a role on an account that has sub-accounts',
      templateWith((accounts) =>
        accounts.map((account) =>
          account.code === '14'
            ? { ...account, systemRole: 'vat.output' }
            : account,
        ),
      ),
      'role_not_postable',
    ],
    [
      'one role on two accounts',
      templateWith((accounts) => [
        ...accounts,
        extra({ systemRole: 'ar.trade' }),
      ]),
      'role_duplicate',
    ],
    [
      'a role nobody registered',
      templateWith((accounts) => [
        ...accounts,
        extra({ systemRole: 'stock.imaginary' }),
      ]),
      'role_unknown',
    ],
    [
      'a name in one language',
      templateWith((accounts) => [
        ...accounts,
        extra({ name: { en: 'Extra', fr: '' } }),
      ]),
      'name_invalid',
    ],
    [
      'an account that is its own parent',
      templateWith((accounts) => [...accounts, extra({ parentCode: '19' })]),
      'parent_cycle',
    ],
  ])('is refused whole for %s', (_what, template, first) => {
    const failure = failureOf(instantiateTemplate(template, countingIds()));
    expect(failure?.code).toBe(ACCOUNT_ERRORS.CHART_INVALID);
    expect(failure?.details).toMatchObject({
      template: 'test.standard',
      first,
    });
  });

  it.failing('is refused for a code that breaks the country’s pattern', () => {
    const template = templateWith((accounts) => [
      ...accounts,
      extra({ code: 'X19' }),
    ]);
    expect(instantiateTemplate(template, countingIds()).ok).toBe(true);
    expect(
      failureOf(
        instantiateTemplate(template, countingIds(), {
          codePattern: TEST_CODE_PATTERN,
        }),
      )?.details,
    ).toMatchObject({ issues: 1, first: 'code_pattern' });
  });

  it.failing(
    'gives an empty chart from an empty template, which then lacks every role',
    () => {
      // An empty chart breaks no rule of its own. What catches it is the
      // check on roles: nothing can be posted anywhere.
      const empty = templateWith(() => []);
      const result = instantiateTemplate(empty, countingIds());
      expect(result.ok).toBe(true);
      expect(
        missingRoles(result.ok ? result.value : [], ['cash.main']),
      ).toEqual(['cash.main']);
    },
  );
});

describe('the roles a chart is missing', () => {
  it.failing.each([
    ['held by nobody', createTestChart(), 'inventory.goods'],
    [
      'held only by an archived account',
      testChartWith(IDS.oldCosts, { systemRole: 'expense.cogs' }),
      'expense.cogs',
    ],
    [
      'held by an account that has sub-accounts',
      testChartWith(IDS.cash, { systemRole: 'mobile_money.main' }),
      'mobile_money.main',
    ],
    [
      'held by an account marked as one that cannot be posted to',
      testChartWith(IDS.receivables, { isPostable: false }),
      'ar.trade',
    ],
  ])('include one %s', (_what, chart, role) => {
    expect(missingRoles(chart, ['cash.main', role])).toEqual([role]);
  });

  it.failing('are listed once each, in the order asked', () => {
    expect(
      missingRoles(createTestChart(), [
        'vat.output',
        'inventory.goods',
        'vat.output',
        'cash.main',
      ]),
    ).toEqual(['vat.output', 'inventory.goods']);
  });
});

describe('proposing accounts for roles a chart lacks', () => {
  const propose = (chart = createTestChart(), roles = ['mobile_money.main']) =>
    proposeAccountsForRoles(TEST_CHART_TEMPLATE, chart, roles, countingIds());

  it.failing(
    'asks the person to choose when the template has no account for the role',
    () => {
      expect(propose(createTestChart(), ['vat.output'])).toEqual([
        { role: 'vat.output', action: 'choose', reason: 'not_in_template' },
      ]);
    },
  );

  it.failing.each([
    ['holds another role', { systemRole: 'inventory.goods' }],
    ['is archived', { status: 'ARCHIVED' as const, isPostable: false }],
    ['is a branch’s own', { ownerBranchId: 'branch-x' }],
  ])(
    'asks the person to choose when the account with the template’s code %s',
    (_what, change) => {
      // The business reused code 141, which the template gives to wallets.
      const chart = testChartWith(IDS.stock, { code: '141', ...change });
      expect(propose(chart)).toEqual([
        {
          role: 'mobile_money.main',
          action: 'choose',
          reason: 'code_in_use',
        },
      ]);
    },
  );

  it.failing(
    'asks the person to choose when the account it would sit beneath is of another type',
    () => {
      // The business reused code 14 for an expense account.
      const chart = testChartWith(IDS.rent, { code: '14' });
      expect(propose(chart)).toEqual([
        { role: 'mobile_money.main', action: 'choose', reason: 'code_in_use' },
      ]);
    },
  );

  it.failing(
    'asks the person to choose when the account it would sit beneath holds a role',
    () => {
      // Code 14 is the receivables account here, which holds ar.trade: a
      // sub-account would have to take that role over, which is not what
      // was asked.
      const chart = testChartWith(IDS.receivables, { code: '14' });
      expect(propose(chart)).toEqual([
        { role: 'mobile_money.main', action: 'choose', reason: 'code_in_use' },
      ]);
    },
  );
});

describe('reading a chart from a CSV file', () => {
  const reasonOf = (text: unknown) => {
    const failure = failureOf(parseChartCsv(text));
    expect(failure?.code ?? 'ok').toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
    return failure?.details as { reason: string; line: number | null };
  };

  it.failing.each([
    ['nothing', ''],
    ['only blank lines', '\n \n\r\n'],
    ['something that is not text', 42],
    ['no file at all', undefined],
  ])('refuses %s', (_what, text) => {
    expect(reasonOf(text)).toMatchObject({ reason: 'empty' });
  });

  it.failing('refuses a file that is far too large to be a chart', () => {
    expect(
      reasonOf(`code,name,type\n${'x'.repeat(CHART_IMPORT_MAX_LENGTH)}`),
    ).toMatchObject({ reason: 'too_large' });
  });

  it.failing('refuses a header with a column it does not know', () => {
    expect(reasonOf('code,name,type,balance\n1,Assets,ASSET,0')).toEqual({
      reason: 'unknown_column',
      line: 1,
    });
  });

  it.failing('refuses a header that names a column twice', () => {
    expect(reasonOf('code,name,type,Code\n1,Assets,ASSET,1')).toEqual({
      reason: 'duplicate_column',
      line: 1,
    });
    // "parent" and "parent_code" are one column under two names.
    expect(
      reasonOf('code,name,type,parent,parent_code\n1,Assets,ASSET,,'),
    ).toMatchObject({ reason: 'duplicate_column' });
  });

  it.failing.each([
    ['the code', 'name,type\nAssets,ASSET'],
    ['the type', 'code,name\n1,Assets'],
    ['any name', 'code,type\n1,ASSET'],
    ['one of the two languages', 'code,type,name_en\n1,ASSET,Assets'],
  ])('refuses a header without %s', (_what, text) => {
    expect(reasonOf(text)).toEqual({ reason: 'missing_column', line: 1 });
  });

  it.failing('refuses a header with no rows beneath it', () => {
    expect(reasonOf('code,name,type\n')).toMatchObject({ reason: 'no_rows' });
  });

  it.failing(
    'refuses a row with more cells than there are columns, and says which line',
    () => {
      expect(
        reasonOf('code,name,type\n1,Assets,ASSET\n10,Cash, till,ASSET'),
      ).toEqual({ reason: 'too_many_cells', line: 3 });
    },
  );

  it.failing('refuses a quote that is never closed', () => {
    expect(reasonOf('code,name,type\n1,"Assets,ASSET')).toMatchObject({
      reason: 'quotes',
    });
  });

  it.failing('refuses more rows than a chart may have accounts', () => {
    const rows = Array.from({ length: 5001 }, (_, n) => `${n},Account,ASSET`);
    expect(reasonOf(`code,name,type\n${rows.join('\n')}`)).toEqual({
      reason: 'too_many_rows',
      line: null,
      max: 5000,
    });
  });

  it.failing('never repeats a cell’s own text in the error', () => {
    const failure = failureOf(
      parseChartCsv('code,name,type,secret_column\n1,Assets,ASSET,hunter2'),
    );
    expect(JSON.stringify([failure?.details])).not.toMatch(
      /secret_column|hunter2/,
    );
  });
});

describe('turning the rows of a file into a chart', () => {
  const FILE = [
    'code,name_en,name_fr,type,parent,subtype,role,currency',
    '1,Assets,Actifs,ASSET,,,,',
    '10,Cash,Caisse,ASSET,1,CASH,,',
    '101,Main till,Caisse principale,ASSET,10,,cash.main,',
    '11,Bank,Banque,ASSET,1,BANK,,XTS',
    '12,Receivables,Clients,ASSET,1,AR,,',
    '4,Sales,Ventes,INCOME,,,income.sales.goods,',
  ];

  const rowsOf = (lines: string[] = FILE) => {
    const parsed = parseChartCsv(lines.join('\n'));
    if (!parsed.ok) throw new Error('the test file itself did not parse');
    return parsed.value;
  };

  const plan = (
    lines: string[] = FILE,
    options: Partial<ChartImportOptions> = {},
  ) =>
    planChartImport(rowsOf(lines), {
      newId: countingIds(),
      requiredRoles: [],
      ...options,
    });

  const reasonOf = (
    lines: string[],
    options: Partial<ChartImportOptions> = {},
  ) => {
    const failure = failureOf(plan(lines, options));
    expect(failure?.code ?? 'ok').toBe(ACCOUNT_ERRORS.IMPORT_INVALID);
    return failure?.details as { reason: string; line: number | null };
  };

  const withLine = (line: string) => [...FILE, line];

  it.failing.each([
    [
      'a code used on two rows',
      '12,Again,Encore,ASSET,1,,,',
      'code_duplicate',
      8,
    ],
    [
      'a type that is not one of the five',
      '13,Stock,Stocks,GOODS,1,,,',
      'type_invalid',
      8,
    ],
    [
      'a parent that is not in the file',
      '13,Stock,Stocks,ASSET,9,,,',
      'parent_missing',
      8,
    ],
    ['a row with no name', '13,,,ASSET,1,,,', 'name_invalid', 8],
    [
      'a role nobody registered',
      '13,Stock,Stocks,ASSET,1,,stock.imaginary,',
      'role_unknown',
      8,
    ],
    [
      'a code that is not a code',
      '1 3,Stock,Stocks,ASSET,1,,,',
      'code_invalid',
      8,
    ],
    [
      'a sub-account of another type than its parent',
      '13,Stock,Stocks,EXPENSE,1,,,',
      'type_differs_from_parent',
      8,
    ],
    [
      'a currency that is not a code',
      '13,Stock,Stocks,ASSET,1,,,FRANCS',
      'currency_invalid',
      8,
    ],
    [
      'a role the file gives to two accounts',
      '13,Stock,Stocks,ASSET,1,,cash.main,',
      'role_duplicate',
      4,
    ],
    [
      'a subtype with a space in it',
      '13,Stock,Stocks,ASSET,1,MY STOCK,,',
      'subtype_invalid',
      8,
    ],
  ])('refuses %s, and says which line', (_what, line, reason, at) => {
    expect(reasonOf(withLine(line))).toEqual({ reason, line: at });
  });

  it.failing(
    'refuses a role on an account that has sub-accounts in the file',
    () => {
      const lines = FILE.map((line) =>
        line.startsWith('10,')
          ? '10,Cash,Caisse,ASSET,1,CASH,bank.main,'
          : line,
      );
      expect(reasonOf(lines)).toEqual({ reason: 'role_not_postable', line: 3 });
    },
  );

  it.failing('refuses a code that breaks the country’s pattern', () => {
    expect(
      reasonOf(withLine('ST13,Stock,Stocks,ASSET,1,,,'), {
        codePattern: TEST_CODE_PATTERN,
      }),
    ).toEqual({ reason: 'code_pattern', line: 8 });
  });

  it.failing('refuses accounts whose parents lead round in a ring', () => {
    const lines = [
      FILE[0] as string,
      '1,Assets,Actifs,ASSET,2,,,',
      '2,More,Encore,ASSET,1,,,',
    ];
    expect(reasonOf(lines)).toMatchObject({ reason: 'parent_cycle' });
  });

  it.failing(
    'refuses a mapping that names a role nobody registered, or an account not in the file',
    () => {
      expect(
        reasonOf(FILE, { roleMapping: { 'stock.imaginary': '12' } }),
      ).toMatchObject({ reason: 'role_unknown' });
      expect(
        reasonOf(FILE, { roleMapping: { 'ar.trade': '999' } }),
      ).toMatchObject({ reason: 'role_account_missing' });
    },
  );

  it.failing(
    'refuses a mapping that puts a role on an account with sub-accounts',
    () => {
      expect(reasonOf(FILE, { roleMapping: { 'ar.trade': '10' } })).toEqual({
        reason: 'role_not_postable',
        line: 3,
      });
    },
  );

  it.failing('refuses a mapping that puts two roles on one account', () => {
    // One account holds one role: the second mapping replaces the first,
    // leaving ar.trade unheld, which the products need.
    const failure = failureOf(
      plan(FILE, {
        roleMapping: { 'ar.trade': '12', 'inventory.goods': '12' },
        requiredRoles: ['ar.trade', 'inventory.goods'],
      }),
    );
    expect(failure?.code).toBe(ACCOUNT_ERRORS.IMPORT_ROLES_UNMAPPED);
    expect(failure?.details).toEqual({ count: 1, first: 'ar.trade' });
  });

  it.failing('refuses no rows', () => {
    expect(
      failureOf(
        planChartImport([], { newId: countingIds(), requiredRoles: [] }),
      )?.details,
    ).toMatchObject({ reason: 'no_rows' });
  });

  describe('when the business’s products need roles', () => {
    it.failing(
      'refuses a chart that leaves one without an account, and says how many',
      () => {
        const failure = failureOf(
          plan(FILE, {
            requiredRoles: ['cash.main', 'ar.trade', 'bank.main'],
          }),
        );
        expect(failure?.code).toBe(ACCOUNT_ERRORS.IMPORT_ROLES_UNMAPPED);
        expect(failure?.details).toEqual({ count: 2, first: 'ar.trade' });
      },
    );

    it.failing('lists the roles still to map, for the screen that asks', () => {
      expect(
        unmappedRoles(rowsOf(), { 'ar.trade': '12' }, [
          'cash.main',
          'ar.trade',
          'bank.main',
          'vat.output',
        ]),
      ).toEqual(['bank.main', 'vat.output']);
    });

    it.failing(
      'does not count a role the mapping moved off the account the file gave it to',
      () => {
        // The file puts cash.main on 101; the mapping moves it to 12. It is
        // then held once, by 12, and 101 holds nothing.
        const moved = plan(FILE, {
          roleMapping: { 'cash.main': '12' },
          requiredRoles: ['cash.main'],
        });
        expect(moved.ok).toBe(true);
        if (moved.ok) {
          expect(
            moved.value
              .filter((account) => account.systemRole === 'cash.main')
              .map((account) => account.code),
          ).toEqual(['12']);
        }
      },
    );
  });

  describe('suggesting which account could hold a role', () => {
    it.failing(
      'suggests nothing for a role whose template code is not in the file',
      () => {
        expect(
          suggestRoleMapping(rowsOf(), TEST_CHART_TEMPLATE, [
            'mobile_money.main',
          ]),
        ).toEqual({});
      },
    );

    it.failing(
      'does not suggest an account that has sub-accounts in the file',
      () => {
        // The template puts ar.trade on 12. Here 12 is a parent.
        const lines = withLine(
          '121,Local customers,Clients locaux,ASSET,12,,,',
        );
        expect(
          suggestRoleMapping(rowsOf(lines), TEST_CHART_TEMPLATE, ['ar.trade']),
        ).toEqual({});
      },
    );

    it.failing(
      'does not suggest an account the file already gives another role',
      () => {
        const lines = FILE.map((line) =>
          line.startsWith('12,')
            ? '12,Receivables,Clients,ASSET,1,AR,inventory.goods,'
            : line,
        );
        expect(
          suggestRoleMapping(rowsOf(lines), TEST_CHART_TEMPLATE, ['ar.trade']),
        ).toEqual({});
      },
    );

    it.failing('does not suggest for a role the file already places', () => {
      expect(
        suggestRoleMapping(rowsOf(), TEST_CHART_TEMPLATE, ['cash.main']),
      ).toEqual({});
    });
  });
});
