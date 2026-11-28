import { localizedText } from '@hk/platform/universal';
import type { Account } from './account';
import {
  branchMayExtend,
  branchMayPostTo,
  isVisibleInBranch,
  judgePosting,
} from './branch';
import {
  parseChartCsv,
  planChartImport,
  suggestRoleMapping,
  unmappedRoles,
} from './chart-import';
import { findChartIssues } from './chart-rules';
import {
  parseAccountCode,
  parseAccountCurrency,
  parseBranchPolicy,
  parseSubtype,
} from './fields';
import {
  instantiateTemplate,
  missingRoles,
  proposeAccountsForRoles,
} from './template';
import {
  TEST_ACCOUNT_IDS as IDS,
  TEST_BRANCH_1,
  TEST_BRANCH_2,
  TEST_CHART_TEMPLATE,
  TEST_CODE_PATTERN,
  countingIds,
  createTestChart,
  testChartWith,
} from './test-chart';

/**
 * Where a chart comes from, and how branches use it: what is allowed. The
 * refusals are in rules.failure.spec.ts and sources.failure.spec.ts.
 *
 * Every chart, file and id here is invented.
 */

const valueOf = <T>(result: { ok: boolean; value?: T; error?: unknown }): T => {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  }
  return result.value as T;
};

const byCode = (chart: readonly Account[], code: string): Account =>
  chart.find((account) => account.code === code) as Account;

describe('a field of an account', () => {
  it('accepts the codes charts really use, trimmed', () => {
    for (const code of ['411100', '1210', 'A-100', 'BANK_1', '5.1', 'x']) {
      expect(parseAccountCode(` ${code} `)).toEqual({ ok: true, value: code });
    }
    expect(parseAccountCode('411', TEST_CODE_PATTERN)).toEqual({
      ok: true,
      value: '411',
    });
    expect(parseAccountCode('1'.repeat(20)).ok).toBe(true);
  });

  it('accepts the same code twice running against a pattern made to remember its place', () => {
    // A /g or /y pattern keeps a cursor after a match. Used as it is, the
    // second check of a good code would start past its end and fail.
    for (const pattern of [/^[0-9]+$/g, /^[0-9]+$/y]) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect(parseAccountCode('411', pattern)).toEqual({
          ok: true,
          value: '411',
        });
      }
    }
  });

  it('reads a subtype, and a currency or none', () => {
    expect(parseSubtype(' VAT_OUTPUT ')).toEqual({
      ok: true,
      value: 'VAT_OUTPUT',
    });
    expect(parseAccountCurrency('XTS')).toEqual({ ok: true, value: 'XTS' });
    for (const none of [null, undefined, '']) {
      expect(parseAccountCurrency(none)).toEqual({ ok: true, value: null });
    }
  });

  it('gives a list of branches only to a restricted account', () => {
    expect(parseBranchPolicy('BRANCH_RESTRICTED', ['b1', 'b2'])).toEqual({
      ok: true,
      value: {
        branchPolicy: 'BRANCH_RESTRICTED',
        allowedBranchIds: ['b1', 'b2'],
      },
    });
    for (const policy of [
      'INHERIT',
      'BRANCH_EXTENDABLE',
      'HIDDEN_IN_BRANCHES',
    ]) {
      for (const none of [null, undefined, []]) {
        expect(parseBranchPolicy(policy, none)).toEqual({
          ok: true,
          value: { branchPolicy: policy, allowedBranchIds: null },
        });
      }
    }
  });
});

describe('a branch and the chart', () => {
  const chart = createTestChart();
  const at = (id: string) =>
    chart.find((account) => account.id === id) as Account;

  it('lets every branch use an ordinary account', () => {
    for (const branch of [TEST_BRANCH_1, TEST_BRANCH_2]) {
      expect(branchMayPostTo(chart, at(IDS.stock), branch)).toBe(true);
      expect(isVisibleInBranch(chart, at(IDS.stock), branch)).toBe(true);
      expect(judgePosting(chart, IDS.stock, { branchId: branch })).toEqual({
        allowed: true,
      });
    }
  });

  it('lets the branches a restricted account lists use it', () => {
    expect(branchMayPostTo(chart, at(IDS.rent), TEST_BRANCH_1)).toBe(true);
    expect(isVisibleInBranch(chart, at(IDS.rent), TEST_BRANCH_1)).toBe(true);
  });

  it('lets a branch use the account it added for itself', () => {
    expect(
      judgePosting(chart, IDS.akwaTill, { branchId: TEST_BRANCH_1 }),
    ).toEqual({ allowed: true });
    expect(isVisibleInBranch(chart, at(IDS.akwaTill), TEST_BRANCH_1)).toBe(
      true,
    );
  });

  it('takes a branch’s posting to a hidden account, though the branch does not see it', () => {
    // A branch's sale posts to accounts its staff never choose: here,
    // retained earnings stands in for a tax control account.
    expect(isVisibleInBranch(chart, at(IDS.retained), TEST_BRANCH_1)).toBe(
      false,
    );
    expect(branchMayPostTo(chart, at(IDS.retained), TEST_BRANCH_1)).toBe(true);
    expect(
      judgePosting(chart, IDS.retained, { branchId: TEST_BRANCH_1 }),
    ).toEqual({ allowed: true });
  });

  it('lets a branch add accounts beneath one open to it, at any depth', () => {
    expect(branchMayExtend(chart, at(IDS.cash), TEST_BRANCH_2)).toBe(true);
    // The main till is beneath Cash, which is open.
    expect(branchMayExtend(chart, at(IDS.mainTill), TEST_BRANCH_2)).toBe(true);
    // Its own till too.
    expect(branchMayExtend(chart, at(IDS.akwaTill), TEST_BRANCH_1)).toBe(true);
  });

  it('takes a posting in the account’s currency, or with no currency named', () => {
    expect(
      judgePosting(chart, IDS.bank, {
        branchId: TEST_BRANCH_1,
        currency: 'XTS',
      }),
    ).toEqual({ allowed: true });
    expect(judgePosting(chart, IDS.bank, { branchId: TEST_BRANCH_1 })).toEqual({
      allowed: true,
    });
    // An account kept in no particular currency takes any.
    expect(
      judgePosting(chart, IDS.stock, {
        branchId: TEST_BRANCH_1,
        currency: 'XXX',
      }),
    ).toEqual({ allowed: true });
  });
});

describe('a chart from a template', () => {
  it('copies every account, with new ids, linked as the template links them', () => {
    const chart = valueOf(
      instantiateTemplate(TEST_CHART_TEMPLATE, countingIds(), {
        codePattern: TEST_CODE_PATTERN,
      }),
    );
    expect(chart.map((account) => account.code)).toEqual(
      TEST_CHART_TEMPLATE.accounts.map((account) => account.code),
    );
    expect(new Set(chart.map((account) => account.id)).size).toBe(chart.length);
    expect(findChartIssues(chart, { codePattern: TEST_CODE_PATTERN })).toEqual(
      [],
    );

    const cash = byCode(chart, '10');
    const till = byCode(chart, '101');
    expect(till.parentId).toBe(cash.id);
    expect(cash.parentId).toBe(byCode(chart, '1').id);
    expect(byCode(chart, '4').parentId).toBeNull();
  });

  it('marks parents and leaves, and carries roles, locks, policies and currencies over', () => {
    const chart = valueOf(
      instantiateTemplate(TEST_CHART_TEMPLATE, countingIds()),
    );
    expect(byCode(chart, '1')).toMatchObject({
      isPostable: false,
      frameworkClass: '1',
      status: 'ACTIVE',
      version: 1,
    });
    expect(byCode(chart, '10')).toMatchObject({
      isPostable: false,
      branchPolicy: 'BRANCH_EXTENDABLE',
    });
    expect(byCode(chart, '11')).toEqual({
      id: byCode(chart, '11').id,
      code: '11',
      name: localizedText('Bank', 'Banque'),
      type: 'ASSET',
      subtype: 'BANK',
      frameworkClass: null,
      parentId: byCode(chart, '1').id,
      isPostable: true,
      systemRole: 'bank.main',
      locked: true,
      branchPolicy: 'INHERIT',
      allowedBranchIds: null,
      ownerBranchId: null,
      currency: 'XTS',
      status: 'ACTIVE',
      version: 1,
    });
    expect(byCode(chart, '3').branchPolicy).toBe('HIDDEN_IN_BRANCHES');
  });

  it('gives two businesses charts that share nothing', () => {
    const ids = countingIds();
    const first = valueOf(instantiateTemplate(TEST_CHART_TEMPLATE, ids));
    const second = valueOf(instantiateTemplate(TEST_CHART_TEMPLATE, ids));
    const firstIds = new Set(first.map((account) => account.id));
    expect(second.some((account) => firstIds.has(account.id))).toBe(false);
  });

  it('holds every role the template gives', () => {
    const chart = valueOf(
      instantiateTemplate(TEST_CHART_TEMPLATE, countingIds()),
    );
    expect(
      missingRoles(chart, [
        'cash.main',
        'bank.main',
        'ar.trade',
        'mobile_money.main',
        'equity.retained_earnings',
        'income.sales.goods',
      ]),
    ).toEqual([]);
  });
});

describe('proposing accounts for roles a chart lacks', () => {
  it('proposes nothing for roles the chart already has', () => {
    expect(
      proposeAccountsForRoles(
        TEST_CHART_TEMPLATE,
        createTestChart(),
        ['cash.main', 'ar.trade'],
        countingIds(),
      ),
    ).toEqual([]);
  });

  it('proposes the template’s account, with the accounts above it the chart lacks', () => {
    // The made-up chart has no mobile money: the template has 14 and 141.
    const chart = createTestChart();
    const [proposal] = proposeAccountsForRoles(
      TEST_CHART_TEMPLATE,
      chart,
      ['mobile_money.main'],
      countingIds(),
    );
    expect(proposal).toMatchObject({
      role: 'mobile_money.main',
      action: 'create',
      // Assets already has sub-accounts: nothing becomes a parent.
      becomesParentId: null,
    });
    if (proposal?.action !== 'create') throw new Error('expected a creation');
    expect(proposal.accounts.map((account) => account.code)).toEqual([
      '14',
      '141',
    ]);
    const [parent, wallet] = proposal.accounts as [Account, Account];
    expect(parent).toMatchObject({ parentId: IDS.assets, isPostable: false });
    expect(wallet).toMatchObject({
      parentId: parent.id,
      isPostable: true,
      systemRole: 'mobile_money.main',
    });
    // Created as proposed, the chart is sound and has the role.
    const after = [...chart, ...proposal.accounts];
    expect(findChartIssues(after)).toEqual([]);
    expect(missingRoles(after, ['mobile_money.main'])).toEqual([]);
  });

  it('proposes giving the role to an account that already has the template’s code and is free', () => {
    // The business already made 141 itself, with no role.
    const chart = testChartWith(IDS.stock, { code: '141' });
    expect(
      proposeAccountsForRoles(
        TEST_CHART_TEMPLATE,
        chart,
        ['mobile_money.main'],
        countingIds(),
      ),
    ).toEqual([
      { role: 'mobile_money.main', action: 'assign', accountId: IDS.stock },
    ]);
  });

  it('says when creating would make an existing account a parent, so its postings can be checked', () => {
    // Code 14 exists here as a leaf with no role.
    const chart = testChartWith(IDS.stock, { code: '14' });
    const [proposal] = proposeAccountsForRoles(
      TEST_CHART_TEMPLATE,
      chart,
      ['mobile_money.main'],
      countingIds(),
    );
    expect(proposal).toMatchObject({
      action: 'create',
      becomesParentId: IDS.stock,
    });
    if (proposal?.action !== 'create') throw new Error('expected a creation');
    expect(proposal.accounts.map((account) => account.code)).toEqual(['141']);
  });

  it('answers for each role asked, in order', () => {
    expect(
      proposeAccountsForRoles(
        TEST_CHART_TEMPLATE,
        createTestChart(),
        ['vat.output', 'cash.main', 'mobile_money.main'],
        countingIds(),
      ).map((proposal) => [proposal.role, proposal.action]),
    ).toEqual([
      ['vat.output', 'choose'],
      ['mobile_money.main', 'create'],
    ]);
  });
});

describe('reading a chart from a CSV file', () => {
  it('reads rows under a header, in any column order and letter case', () => {
    const rows = valueOf(
      parseChartCsv(
        [
          'Type, Code ,NAME,Parent',
          'ASSET,1,Assets,',
          'asset,10, Cash ,1',
        ].join('\n'),
      ),
    );
    expect(rows).toEqual([
      {
        line: 2,
        code: '1',
        nameEn: 'Assets',
        nameFr: 'Assets',
        type: 'ASSET',
        parentCode: null,
        subtype: null,
        role: null,
        currency: null,
      },
      {
        line: 3,
        code: '10',
        // One name serves both languages.
        nameEn: 'Cash',
        nameFr: 'Cash',
        type: 'ASSET',
        parentCode: '1',
        subtype: null,
        role: null,
        currency: null,
      },
    ]);
  });

  it('reads the two languages, the optional columns and their other names', () => {
    const rows = valueOf(
      parseChartCsv(
        [
          'code,name_en,name_fr,type,parent_code,subtype,system_role,currency',
          '11,Bank,Banque,ASSET,1,bank,bank.main,xts',
        ].join('\n'),
      ),
    );
    expect(rows[0]).toEqual({
      line: 2,
      code: '11',
      nameEn: 'Bank',
      nameFr: 'Banque',
      type: 'ASSET',
      parentCode: '1',
      subtype: 'BANK',
      role: 'bank.main',
      currency: 'XTS',
    });
  });

  it('reads a file as a spreadsheet in French saves it: semicolons, a byte-order mark, Windows line ends', () => {
    const rows = valueOf(
      parseChartCsv(
        '\uFEFFcode;name;type\r\n1;Actifs;ASSET\r\n10;"Caisse; principale";ASSET\r\n',
      ),
    );
    expect(rows.map((row) => [row.line, row.code, row.nameFr])).toEqual([
      [2, '1', 'Actifs'],
      [3, '10', 'Caisse; principale'],
    ]);
  });

  it('skips blank lines, and takes a row that stops short as having empty cells', () => {
    const rows = valueOf(
      parseChartCsv(
        'code,name,type,parent\n\n1,Assets,ASSET\n   \n2,Debts,LIABILITY,\n',
      ),
    );
    expect(rows.map((row) => [row.code, row.parentCode])).toEqual([
      ['1', null],
      ['2', null],
    ]);
  });

  it('keeps quotes and commas that are inside a quoted name', () => {
    const rows = valueOf(
      parseChartCsv('code,name,type\n1,"Cash, ""petty""",ASSET'),
    );
    expect(rows[0]?.nameEn).toBe('Cash, "petty"');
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
  ].join('\n');

  const rows = () => valueOf(parseChartCsv(FILE));

  it('makes a sound chart, linked by the parent codes, with new ids', () => {
    const chart = valueOf(
      planChartImport(rows(), {
        newId: countingIds(),
        requiredRoles: ['cash.main', 'income.sales.goods'],
        codePattern: TEST_CODE_PATTERN,
      }),
    );
    expect(findChartIssues(chart, { codePattern: TEST_CODE_PATTERN })).toEqual(
      [],
    );
    expect(chart.map((account) => account.code)).toEqual([
      '1',
      '10',
      '101',
      '11',
      '12',
      '4',
    ]);
    expect(byCode(chart, '101')).toEqual({
      id: byCode(chart, '101').id,
      code: '101',
      name: localizedText('Main till', 'Caisse principale'),
      type: 'ASSET',
      // No subtype of its own: its parent's.
      subtype: 'CASH',
      frameworkClass: null,
      parentId: byCode(chart, '10').id,
      isPostable: true,
      systemRole: 'cash.main',
      // An imported chart is the business's own.
      locked: false,
      branchPolicy: 'INHERIT',
      allowedBranchIds: null,
      ownerBranchId: null,
      currency: null,
      status: 'ACTIVE',
      version: 1,
    });
    expect(byCode(chart, '1')).toMatchObject({
      isPostable: false,
      subtype: 'GENERAL',
    });
    expect(byCode(chart, '11').currency).toBe('XTS');
    expect(chart.some((account) => account.locked)).toBe(false);
  });

  it('accepts rows in any order: a sub-account may come before its parent', () => {
    const shuffled = [...rows()].reverse();
    const chart = valueOf(
      planChartImport(shuffled, { newId: countingIds(), requiredRoles: [] }),
    );
    expect(byCode(chart, '101').parentId).toBe(byCode(chart, '10').id);
    expect(findChartIssues(chart)).toEqual([]);
  });

  it('adds the mapping’s roles to the file’s own', () => {
    const chart = valueOf(
      planChartImport(rows(), {
        newId: countingIds(),
        roleMapping: { 'ar.trade': '12', 'bank.main': '11' },
        requiredRoles: ['cash.main', 'ar.trade', 'bank.main'],
      }),
    );
    expect(
      chart
        .filter((account) => account.systemRole !== null)
        .map((account) => [account.code, account.systemRole]),
    ).toEqual([
      ['101', 'cash.main'],
      ['11', 'bank.main'],
      ['12', 'ar.trade'],
      ['4', 'income.sales.goods'],
    ]);
  });

  it('suggests the accounts whose codes the country’s template uses for a role', () => {
    const suggestions = suggestRoleMapping(rows(), TEST_CHART_TEMPLATE, [
      'cash.main',
      'ar.trade',
      'bank.main',
      'mobile_money.main',
    ]);
    // cash.main is already placed by the file; mobile money has no match.
    expect(suggestions).toEqual({ 'ar.trade': '12', 'bank.main': '11' });
    // With the suggestions taken, nothing the products need is unmapped.
    expect(
      unmappedRoles(rows(), suggestions, [
        'cash.main',
        'ar.trade',
        'bank.main',
      ]),
    ).toEqual([]);
    expect(
      planChartImport(rows(), {
        newId: countingIds(),
        roleMapping: suggestions,
        requiredRoles: ['cash.main', 'ar.trade', 'bank.main'],
      }).ok,
    ).toBe(true);
  });
});
