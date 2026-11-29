import type {
  BalanceSheet,
  GeneralLedger,
  ProfitAndLoss,
  StatementSection,
  TrialBalance,
} from '@hk/core/ledger/domain';

/**
 * Reports as plain text, for golden files a person can read and check by
 * hand. English names; amounts as the reports give them.
 */

const NAME = 44;
const AMOUNT = 14;

const name = (text: string): string =>
  (text.length > NAME ? `${text.slice(0, NAME - 1)}…` : text).padEnd(NAME);

const amount = (text: string): string => text.padStart(AMOUNT);

const scopeOf = (branchId: string | null, branches: Record<string, string>) =>
  branchId === null ? 'whole business' : `branch ${branches[branchId] ?? '?'}`;

export const renderTrialBalance = (
  report: TrialBalance,
  branches: Record<string, string>,
): string => {
  const lines = [
    `TRIAL BALANCE, ${report.from} to ${report.to}, ${scopeOf(report.branchId, branches)}, ${report.currency}`,
    '',
    `${'code'.padEnd(8)}${name('account')}${amount('opening dr')}${amount('opening cr')}${amount('moved dr')}${amount('moved cr')}${amount('closing dr')}${amount('closing cr')}`,
  ];
  for (const row of report.rows) {
    lines.push(
      `${row.code.padEnd(8)}${name(row.name.en)}${amount(row.opening.debit)}${amount(row.opening.credit)}${amount(row.movement.debit)}${amount(row.movement.credit)}${amount(row.closing.debit)}${amount(row.closing.credit)}`,
    );
  }
  const totals = report.totals;
  lines.push(
    `${''.padEnd(8)}${name('TOTAL')}${amount(totals.opening.debit)}${amount(totals.opening.credit)}${amount(totals.movement.debit)}${amount(totals.movement.credit)}${amount(totals.closing.debit)}${amount(totals.closing.credit)}`,
    `balanced: ${report.balanced ? 'yes' : 'NO'}`,
  );
  return lines.join('\n');
};

const renderSection = (title: string, section: StatementSection): string[] => [
  title,
  ...section.rows.map(
    (row) =>
      `${'  '.repeat(row.depth + 1)}${row.code.padEnd(8)}${name(row.name.en).slice(0, NAME - 2 * row.depth)}${amount(row.amount)}`,
  ),
  `  ${'total'.padEnd(8 + NAME)}${amount(section.total)}`,
];

export const renderProfitAndLoss = (
  report: ProfitAndLoss,
  branches: Record<string, string>,
): string =>
  [
    `PROFIT AND LOSS, ${report.from} to ${report.to}, ${scopeOf(report.branchId, branches)}, ${report.currency}`,
    '',
    ...renderSection('Income', report.income),
    '',
    ...renderSection('Expenses', report.expenses),
    '',
    `  ${'result'.padEnd(8 + NAME)}${amount(report.result)}`,
  ].join('\n');

export const renderBalanceSheet = (
  report: BalanceSheet,
  branches: Record<string, string>,
): string =>
  [
    `BALANCE SHEET at ${report.asOf}, ${scopeOf(report.branchId, branches)}, ${report.currency}`,
    '',
    ...renderSection('Assets', report.assets),
    '',
    ...renderSection('Liabilities', report.liabilities),
    '',
    ...renderSection('Equity', report.equity),
    `  ${'result not yet closed'.padEnd(8 + NAME)}${amount(report.resultNotClosed)}`,
    '',
    `  ${'total assets'.padEnd(8 + NAME)}${amount(report.totalAssets)}`,
    `  ${'total liabilities and equity'.padEnd(8 + NAME)}${amount(report.totalLiabilitiesAndEquity)}`,
    `balanced: ${report.balanced ? 'yes' : 'NO'}`,
  ].join('\n');

export const renderGeneralLedger = (
  report: GeneralLedger,
  branches: Record<string, string>,
  title = 'GENERAL LEDGER',
): string => {
  const lines = [
    `${title}, ${report.from} to ${report.to}, ${scopeOf(report.branchId, branches)}, ${report.currency}`,
  ];
  for (const account of report.accounts) {
    lines.push(
      '',
      `${account.code} ${account.name.en}`,
      `  ${'opening'.padEnd(56)}${amount('')}${amount('')}${amount(account.opening)}`,
    );
    for (const entry of account.entries) {
      const what = `${entry.postingDate} ${entry.journalNumber.padEnd(17)} ${branches[entry.branchId] ?? '?'} ${entry.documentType}`;
      lines.push(
        `  ${what.padEnd(56).slice(0, 56)}${amount(entry.debit)}${amount(entry.credit)}${amount(entry.balance)}`,
      );
    }
    lines.push(
      `  ${'total and closing'.padEnd(56)}${amount(account.totalDebit)}${amount(account.totalCredit)}${amount(account.closing)}`,
    );
  }
  return lines.join('\n');
};
