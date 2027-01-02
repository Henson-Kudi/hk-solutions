import type {
  AccountType,
  BranchPolicy,
  ChartTemplate,
  ChartTemplateAccount,
  PackChart,
  RegisteredSystemRole,
} from '@hk/country-packs/kernel';
import { localizedText } from '@hk/platform/universal';

/**
 * Chart of accounts templates for Cameroon: SYSCOHADA révisé.
 *
 * Two templates:
 *   - "syscohada.normal": the système normal, with the common accounts of
 *     classes 1 to 8;
 *   - "syscohada.smt": the système minimal de trésorerie for very small
 *     entities, a shorter list.
 *
 * Class 9 (commitments and cost accounting) is left out: nothing posts to it.
 *
 * Account numbers and French names were checked on 2026-11-28 against the
 * "Liste des comptes" of the Acte uniforme relatif au droit comptable et à
 * l'information financière (Journal Officiel OHADA, 15 February 2017, pages
 * 216 to 266), and for a few accounts against the account's own section
 * (pages 271 to 536). Every account here is in the handbook under this
 * number and name. English names are our own translations.
 *
 * STILL UNCONFIRMED: which account holds each role, and what belongs in the
 * SMT list. Those are judgements an accountant makes
 * (docs/country-packs/cm.md).
 *
 * The handbook labels the fourth-digit accounts of 601, 701 and 706 only
 * "dans la Région", "hors Région", "sur internet" and so on, and 4621 only
 * "Principal". Their names here repeat the parent's name in front so they
 * read on their own. "La
 * Région" is the OHADA area.
 *
 * The plan of accounts has more levels than this template uses. 4441 and
 * 4449 have no parent here because their parent, 444, would mix a liability
 * and an asset.
 *
 * A SYSCOHADA class mixes account types: class 4 holds receivables and
 * payables. A parent and its sub-accounts must share a type, so where a
 * two-digit account would mix them (40, 41, 44) the template starts at the
 * three-digit account.
 */

interface Extra {
  parent?: string;
  role?: RegisteredSystemRole;
  locked?: boolean;
  branchPolicy?: BranchPolicy;
  currency?: string;
}

const account = (
  code: string,
  fr: string,
  en: string,
  type: AccountType,
  subtype: string,
  extra: Extra = {},
): ChartTemplateAccount => ({
  code,
  name: localizedText(en, fr),
  type,
  subtype,
  frameworkClass: code.slice(0, 1),
  ...(extra.parent === undefined ? {} : { parentCode: extra.parent }),
  ...(extra.role === undefined ? {} : { systemRole: extra.role }),
  // An account a posting rule depends on cannot be renumbered or re-purposed.
  ...(extra.role === undefined && !extra.locked ? {} : { locked: true }),
  ...(extra.branchPolicy === undefined
    ? {}
    : { branchPolicy: extra.branchPolicy }),
  ...(extra.currency === undefined ? {} : { currency: extra.currency }),
});

const HIDDEN: BranchPolicy = 'HIDDEN_IN_BRANCHES';
const EXTENDABLE: BranchPolicy = 'BRANCH_EXTENDABLE';

// prettier-ignore
const NORMAL_ACCOUNTS: readonly ChartTemplateAccount[] = [
  // Class 1: equity and long-term liabilities
  account('10', 'Capital', 'Capital', 'EQUITY', 'CAPITAL', { branchPolicy: HIDDEN }),
  account('101', 'Capital social', 'Share capital', 'EQUITY', 'CAPITAL', { parent: '10', role: 'equity.capital', branchPolicy: HIDDEN }),
  account('103', 'Capital personnel', "Owner's capital", 'EQUITY', 'CAPITAL', { parent: '10', role: 'equity.owner_capital', branchPolicy: HIDDEN }),
  account('104', "Compte de l'exploitant", "Owner's account", 'EQUITY', 'CAPITAL', { parent: '10', role: 'equity.owner_account', branchPolicy: HIDDEN }),
  account('11', 'Réserves', 'Reserves', 'EQUITY', 'RESERVES', { branchPolicy: HIDDEN }),
  account('111', 'Réserve légale', 'Legal reserve', 'EQUITY', 'RESERVES', { parent: '11', branchPolicy: HIDDEN }),
  account('12', 'Report à nouveau', 'Retained earnings', 'EQUITY', 'RETAINED_EARNINGS', { branchPolicy: HIDDEN }),
  account('121', 'Report à nouveau créditeur', 'Retained earnings (credit)', 'EQUITY', 'RETAINED_EARNINGS', { parent: '12', role: 'equity.retained_earnings', branchPolicy: HIDDEN }),
  account('129', 'Report à nouveau débiteur', 'Accumulated losses (debit)', 'EQUITY', 'RETAINED_EARNINGS', { parent: '12', branchPolicy: HIDDEN }),
  account('13', "Résultat net de l'exercice", 'Net result for the year', 'EQUITY', 'CURRENT_RESULT', { branchPolicy: HIDDEN }),
  account('131', 'Résultat net : bénéfice', 'Net result: profit', 'EQUITY', 'CURRENT_RESULT', { parent: '13', role: 'equity.current_year_result', branchPolicy: HIDDEN }),
  account('139', 'Résultat net : perte', 'Net result: loss', 'EQUITY', 'CURRENT_RESULT', { parent: '13', branchPolicy: HIDDEN }),
  account('16', 'Emprunts et dettes assimilées', 'Borrowings and similar debts', 'LIABILITY', 'BORROWINGS'),
  account('162', 'Emprunts et dettes auprès des établissements de crédit', 'Bank borrowings', 'LIABILITY', 'BORROWINGS', { parent: '16' }),
  account('18', 'Dettes liées à des participations et comptes de liaison des établissements et sociétés en participation', 'Related-party debts and branch current accounts', 'LIABILITY', 'INTER_BRANCH', { branchPolicy: HIDDEN }),
  account('185', 'Comptes permanents non bloqués des établissements et succursales', 'Branch current accounts', 'LIABILITY', 'INTER_BRANCH', { parent: '18', role: 'inter_branch.clearing', branchPolicy: HIDDEN }),

  // Class 2: fixed assets
  account('24', 'Matériel, mobilier et actifs biologiques', 'Equipment, furniture and biological assets', 'ASSET', 'FIXED_ASSET'),
  account('244', 'Matériel et mobilier', 'Equipment and furniture', 'ASSET', 'FIXED_ASSET', { parent: '24' }),
  account('245', 'Matériel de transport', 'Vehicles', 'ASSET', 'FIXED_ASSET', { parent: '24' }),
  account('28', 'Amortissements', 'Accumulated depreciation', 'ASSET', 'ACCUMULATED_DEPRECIATION'),
  account('284', 'Amortissements du matériel', 'Accumulated depreciation of equipment', 'ASSET', 'ACCUMULATED_DEPRECIATION', { parent: '28' }),

  // Class 3: stock
  account('31', 'Marchandises', 'Goods for resale', 'ASSET', 'INVENTORY'),
  account('311', 'Marchandises A', 'Goods for resale A', 'ASSET', 'INVENTORY', { parent: '31', role: 'inventory.goods' }),

  // Class 4: third parties
  account('401', 'Fournisseurs, dettes en compte', 'Trade payables', 'LIABILITY', 'AP', { role: 'ap.trade' }),
  account('409', 'Fournisseurs débiteurs', 'Suppliers with debit balances', 'ASSET', 'SUPPLIER_ADVANCES'),
  account('4091', 'Fournisseurs, avances et acomptes versés', 'Advances paid to suppliers', 'ASSET', 'SUPPLIER_ADVANCES', { parent: '409', role: 'supplier_advances' }),
  account('411', 'Clients', 'Trade receivables', 'ASSET', 'AR', { role: 'ar.trade' }),
  account('419', 'Clients créditeurs', 'Customers with credit balances', 'LIABILITY', 'CUSTOMER_ADVANCES'),
  account('4191', 'Clients, avances et acomptes reçus', 'Advances received from customers', 'LIABILITY', 'CUSTOMER_ADVANCES', { parent: '419', role: 'customer_advances' }),
  account('422', 'Personnel, rémunérations dues', 'Salaries payable', 'LIABILITY', 'PAYROLL'),
  account('431', 'Sécurité sociale', 'Social security (CNPS)', 'LIABILITY', 'PAYROLL', { branchPolicy: HIDDEN }),
  account('441', 'État, impôt sur les bénéfices', 'Income tax payable', 'LIABILITY', 'TAX', { branchPolicy: HIDDEN }),
  account('443', 'État, TVA facturée', 'VAT charged', 'LIABILITY', 'VAT_OUTPUT', { branchPolicy: HIDDEN }),
  account('4431', 'TVA facturée sur ventes', 'VAT charged on sales', 'LIABILITY', 'VAT_OUTPUT', { parent: '443', role: 'vat.output', branchPolicy: HIDDEN }),
  account('4432', 'TVA facturée sur prestations de services', 'VAT charged on services', 'LIABILITY', 'VAT_OUTPUT', { parent: '443', branchPolicy: HIDDEN }),
  account('4441', 'État, TVA due', 'VAT payable', 'LIABILITY', 'VAT_PAYABLE', { role: 'vat.payable', branchPolicy: HIDDEN }),
  account('4449', 'État, crédit de TVA à reporter', 'VAT credit carried forward', 'ASSET', 'VAT_CREDIT', { role: 'vat.credit', branchPolicy: HIDDEN }),
  account('445', 'État, TVA récupérable', 'Recoverable VAT', 'ASSET', 'VAT_INPUT', { branchPolicy: HIDDEN }),
  account('4451', 'TVA récupérable sur immobilisations', 'Recoverable VAT on fixed assets', 'ASSET', 'VAT_INPUT', { parent: '445', branchPolicy: HIDDEN }),
  account('4452', 'TVA récupérable sur achats', 'Recoverable VAT on purchases', 'ASSET', 'VAT_INPUT', { parent: '445', role: 'vat.input', branchPolicy: HIDDEN }),
  account('4453', 'TVA récupérable sur transport', 'Recoverable VAT on transport', 'ASSET', 'VAT_INPUT', { parent: '445', branchPolicy: HIDDEN }),
  account('4454', 'TVA récupérable sur services extérieurs et autres charges', 'Recoverable VAT on services and other expenses', 'ASSET', 'VAT_INPUT', { parent: '445', branchPolicy: HIDDEN }),
  account('447', 'État, impôts retenus à la source', 'Taxes withheld at source', 'LIABILITY', 'TAX', { branchPolicy: HIDDEN }),
  // What a company owes its associates for money they paid for it (ADR 0142).
  account('462', 'Associés, comptes courants', "Shareholders' current accounts", 'LIABILITY', 'SHAREHOLDERS', { branchPolicy: HIDDEN }),
  account('4621', 'Associés, comptes courants, principal', "Shareholders' current accounts, principal", 'LIABILITY', 'SHAREHOLDERS', { parent: '462', role: 'shareholders.current_account', branchPolicy: HIDDEN }),
  account('476', "Charges constatées d'avance", 'Prepaid expenses', 'ASSET', 'PREPAYMENTS'),
  account('477', "Produits constatés d'avance", 'Deferred income', 'LIABILITY', 'DEFERRED_INCOME'),
  // Differences on receivables and payables in foreign money at a period
  // end, kept out of the result (AUDCIF Art. 54; ADR 0118).
  account('478', 'Écarts de conversion – actif', 'Conversion differences, assets', 'ASSET', 'FX_CONVERSION'),
  account('4781', "Diminution des créances d'exploitation", 'Decrease in operating receivables', 'ASSET', 'FX_CONVERSION', { parent: '478', role: 'fx.unrealised.loss.receivables' }),
  account('4783', "Augmentation des dettes d'exploitation", 'Increase in operating payables', 'ASSET', 'FX_CONVERSION', { parent: '478', role: 'fx.unrealised.loss.payables' }),
  account('479', 'Écarts de conversion – passif', 'Conversion differences, liabilities', 'LIABILITY', 'FX_CONVERSION'),
  account('4791', "Augmentation des créances d'exploitation", 'Increase in operating receivables', 'LIABILITY', 'FX_CONVERSION', { parent: '479', role: 'fx.unrealised.gain.receivables' }),
  account('4793', "Diminution des dettes d'exploitation", 'Decrease in operating payables', 'LIABILITY', 'FX_CONVERSION', { parent: '479', role: 'fx.unrealised.gain.payables' }),
  account('499', 'Provisions pour risques à court terme', 'Short-term risk provisions', 'LIABILITY', 'PROVISIONS'),
  account('4991', "Provisions pour risques à court terme sur opérations d'exploitation", 'Short-term risk provisions on operations', 'LIABILITY', 'PROVISIONS', { parent: '499', role: 'fx.loss.provision' }),

  // Class 5: cash and bank
  account('52', 'Banques', 'Banks', 'ASSET', 'BANK', { branchPolicy: EXTENDABLE }),
  account('521', 'Banques locales', 'Local banks', 'ASSET', 'BANK', { parent: '52', role: 'bank.main' }),
  account('55', 'Instruments de monnaie électronique', 'Electronic money', 'ASSET', 'MOBILE_MONEY', { branchPolicy: EXTENDABLE }),
  account('552', 'Monnaie électronique : téléphone portable', 'Mobile money wallets', 'ASSET', 'MOBILE_MONEY', { parent: '55', role: 'mobile_money.main' }),
  account('57', 'Caisse', 'Cash', 'ASSET', 'CASH', { branchPolicy: EXTENDABLE }),
  account('571', 'Caisse siège social', 'Cash, head office', 'ASSET', 'CASH', { parent: '57', role: 'cash.main', currency: 'XAF' }),
  account('585', 'Virements de fonds', 'Funds in transit', 'ASSET', 'TRANSFERS'),

  // Class 6: expenses
  account('60', 'Achats et variations de stocks', 'Purchases and changes in stock', 'EXPENSE', 'PURCHASES'),
  account('601', 'Achats de marchandises', 'Purchases of goods for resale', 'EXPENSE', 'PURCHASES', { parent: '60' }),
  account('6011', 'Achats de marchandises dans la Région', 'Purchases of goods within the Region', 'EXPENSE', 'PURCHASES', { parent: '601', role: 'expense.purchases.goods' }),
  account('6012', 'Achats de marchandises hors Région', 'Purchases of goods outside the Region', 'EXPENSE', 'PURCHASES', { parent: '601' }),
  account('6015', 'Frais sur achats', 'Costs on purchases (freight, customs, insurance)', 'EXPENSE', 'PURCHASES', { parent: '601', role: 'expense.purchases.freight' }),
  account('6019', 'Rabais, remises et ristournes obtenus (non ventilés)', 'Trade discounts and rebates received (not allocated)', 'EXPENSE', 'PURCHASES', { parent: '601', role: 'expense.purchases.rebates' }),
  account('603', 'Variations des stocks de biens achetés', 'Change in stock of purchased goods', 'EXPENSE', 'COGS', { parent: '60' }),
  account('6031', 'Variations des stocks de marchandises', 'Change in stock of goods for resale', 'EXPENSE', 'COGS', { parent: '603', role: 'expense.cogs' }),
  account('605', 'Autres achats', 'Other purchases', 'EXPENSE', 'PURCHASES', { parent: '60' }),
  account('61', 'Transports', 'Transport', 'EXPENSE', 'OPERATING'),
  account('612', 'Transports sur ventes', 'Transport on sales', 'EXPENSE', 'OPERATING', { parent: '61', role: 'expense.sales.transport' }),
  account('62', 'Services extérieurs', 'External services', 'EXPENSE', 'OPERATING'),
  account('622', 'Locations, charges locatives', 'Rent and rental charges', 'EXPENSE', 'OPERATING', { parent: '62' }),
  account('63', 'Autres services extérieurs', 'Other external services', 'EXPENSE', 'OPERATING'),
  account('631', 'Frais bancaires', 'Bank charges', 'EXPENSE', 'OPERATING', { parent: '63' }),
  account('6317', 'Frais sur instruments monnaie électronique', 'Electronic money fees', 'EXPENSE', 'OPERATING', { parent: '631' }),
  account('6318', 'Autres frais bancaires', 'Other bank charges', 'EXPENSE', 'OPERATING', { parent: '631' }),
  account('632', "Rémunérations d'intermédiaires et de conseils", 'Fees for intermediaries and advisers', 'EXPENSE', 'OPERATING', { parent: '63' }),
  account('6324', 'Honoraires des professions règlementées', 'Fees of regulated professions (notary, lawyer, accountant)', 'EXPENSE', 'OPERATING', { parent: '632' }),
  account('6325', "Frais d'actes et de contentieux", 'Costs of legal deeds and litigation', 'EXPENSE', 'OPERATING', { parent: '632' }),
  account('6328', 'Divers frais', 'Sundry fees', 'EXPENSE', 'OPERATING', { parent: '632' }),
  account('64', 'Impôts et taxes', 'Taxes and duties', 'EXPENSE', 'TAXES'),
  account('641', 'Impôts et taxes directs', 'Direct taxes and duties', 'EXPENSE', 'TAXES', { parent: '64' }),
  account('6412', 'Patentes, licences et taxes annexes', 'Business licence (patente), licences and related taxes', 'EXPENSE', 'TAXES', { parent: '641' }),
  account('646', "Droits d'enregistrement", 'Registration duties', 'EXPENSE', 'TAXES', { parent: '64' }),
  account('6461', 'Droits de mutation', 'Transfer duties', 'EXPENSE', 'TAXES', { parent: '646' }),
  account('6462', 'Droits de timbre', 'Stamp duties', 'EXPENSE', 'TAXES', { parent: '646' }),
  account('6468', 'Autres droits', 'Other registration duties', 'EXPENSE', 'TAXES', { parent: '646' }),
  account('65', 'Autres charges', 'Other expenses', 'EXPENSE', 'OPERATING'),
  account('656', 'Perte de change sur créances et dettes commerciales', 'Exchange losses on trade receivables and payables', 'EXPENSE', 'OPERATING', { parent: '65', role: 'fx.loss.trade' }),
  account('658', 'Charges diverses', 'Sundry expenses', 'EXPENSE', 'OPERATING', { parent: '65' }),
  account('6588', 'Autres charges diverses', 'Other sundry expenses', 'EXPENSE', 'OPERATING', { parent: '658', role: 'rounding.difference' }),
  account('659', "Charges pour dépréciations et provisions pour risques à court terme d'exploitation", 'Charges for short-term impairments and risk provisions on operations', 'EXPENSE', 'OPERATING', { parent: '65' }),
  account('6591', 'Charges pour provisions sur risques à court terme', 'Charges for short-term risk provisions', 'EXPENSE', 'OPERATING', { parent: '659', role: 'fx.loss.provision.charge' }),
  account('66', 'Charges de personnel', 'Staff costs', 'EXPENSE', 'PAYROLL'),
  account('661', 'Rémunérations directes versées au personnel national', 'Salaries paid to national staff', 'EXPENSE', 'PAYROLL', { parent: '66' }),
  account('664', 'Charges sociales', 'Social charges', 'EXPENSE', 'PAYROLL', { parent: '66' }),
  account('67', 'Frais financiers et charges assimilées', 'Financial expenses', 'EXPENSE', 'FINANCIAL'),
  account('671', 'Intérêts des emprunts', 'Interest on borrowings', 'EXPENSE', 'FINANCIAL', { parent: '67' }),
  account('673', 'Escomptes accordés', 'Discounts allowed', 'EXPENSE', 'FINANCIAL', { parent: '67', role: 'expense.discounts_allowed' }),
  account('676', 'Pertes de change financières', 'Financial exchange losses', 'EXPENSE', 'FINANCIAL', { parent: '67', role: 'fx.loss.financial' }),
  account('68', 'Dotations aux amortissements', 'Depreciation', 'EXPENSE', 'DEPRECIATION'),
  account('681', "Dotations aux amortissements d'exploitation", 'Operating depreciation', 'EXPENSE', 'DEPRECIATION', { parent: '68' }),

  // Class 7: income
  account('70', 'Ventes', 'Sales', 'INCOME', 'SALES'),
  account('701', 'Ventes de marchandises', 'Sales of goods', 'INCOME', 'SALES', { parent: '70' }),
  account('7011', 'Ventes de marchandises dans la Région', 'Sales of goods within the Region', 'INCOME', 'SALES', { parent: '701', role: 'income.sales.goods' }),
  account('7012', 'Ventes de marchandises hors Région', 'Sales of goods outside the Region', 'INCOME', 'SALES', { parent: '701' }),
  account('7015', 'Ventes de marchandises sur internet', 'Sales of goods on the internet', 'INCOME', 'SALES', { parent: '701' }),
  account('7019', 'Rabais, remises, ristournes accordés (non ventilés)', 'Trade discounts and rebates given (not allocated)', 'INCOME', 'SALES', { parent: '701', role: 'income.sales.rebates' }),
  account('706', 'Services vendus', 'Services sold', 'INCOME', 'SALES', { parent: '70' }),
  account('7061', 'Services vendus dans la Région', 'Services sold within the Region', 'INCOME', 'SALES', { parent: '706', role: 'income.sales.services' }),
  account('7069', 'Rabais, remises, ristournes accordés sur services (non ventilés)', 'Trade discounts and rebates given on services (not allocated)', 'INCOME', 'SALES', { parent: '706' }),
  account('707', 'Produits accessoires', 'Ancillary income', 'INCOME', 'SALES', { parent: '70' }),
  account('7071', 'Ports, emballages perdus et autres frais facturés', 'Carriage, packaging and other costs invoiced', 'INCOME', 'SALES', { parent: '707', role: 'income.sales.freight' }),
  account('75', 'Autres produits', 'Other income', 'INCOME', 'OTHER_INCOME'),
  account('756', 'Gains de change sur créances et dettes commerciales', 'Exchange gains on trade receivables and payables', 'INCOME', 'OTHER_INCOME', { parent: '75', role: 'fx.gain.trade' }),
  account('758', 'Produits divers', 'Sundry income', 'INCOME', 'OTHER_INCOME', { parent: '75' }),
  account('7588', 'Autres produits divers', 'Other sundry income', 'INCOME', 'OTHER_INCOME', { parent: '758', role: 'income.other.forfeited_deposits' }),
  account('77', 'Revenus financiers et produits assimilés', 'Financial income', 'INCOME', 'FINANCIAL'),
  account('773', 'Escomptes obtenus', 'Discounts received', 'INCOME', 'FINANCIAL', { parent: '77', role: 'income.discounts_received' }),
  account('776', 'Gains de change financiers', 'Financial exchange gains', 'INCOME', 'FINANCIAL', { parent: '77', role: 'fx.gain.financial' }),

  // Class 8: income tax
  account('89', 'Impôts sur le résultat', 'Income tax', 'EXPENSE', 'INCOME_TAX', { branchPolicy: HIDDEN }),
  account('891', "Impôts sur les bénéfices de l'exercice", 'Income tax for the year', 'EXPENSE', 'INCOME_TAX', { parent: '89', branchPolicy: HIDDEN }),
];

/**
 * Accounts of the normal chart left out of the SMT template.
 *
 * The handbook prescribes no list of accounts for the SMT. It asks for a
 * cash journal, a few registers and three short statements (pages 1074 to
 * 1083). This template is therefore our own construction: the normal chart
 * without what a sole trader on SMT has no use for.
 *
 *   - Kept, because the SMT statements have a line for them: borrowings
 *     (16), equipment and its depreciation (24, 28, 68), taxes (64), interest
 *     (671), the owner's capital and account (103, 104).
 *   - Kept, because a product posts to them: every account holding a role,
 *     including the VAT accounts, which the SMT statements do not show.
 *   - Left out: reserves, income tax on company profits, and detail
 *     accounts. Share capital (101) and the associates' current account
 *     (4621) stay, because they hold a role: a small company keeping the
 *     SMT still records the money its associates put in (ADR 0142).
 */
const NOT_IN_SMT: ReadonlySet<string> = new Set([
  '11',
  '111',
  '4432',
  '4451',
  '4453',
  '4454',
  '447',
  '476',
  '477',
  '585',
  '605',
  '6012',
  '7012',
  '7069',
  '89',
  '891',
]);

export const SYSCOHADA_NORMAL: ChartTemplate = {
  key: 'syscohada.normal',
  name: localizedText('SYSCOHADA: normal system', 'SYSCOHADA : système normal'),
  framework: 'SYSCOHADA',
  accounts: NORMAL_ACCOUNTS,
};

export const SYSCOHADA_SMT: ChartTemplate = {
  key: 'syscohada.smt',
  name: localizedText(
    'SYSCOHADA: minimal cash system (SMT)',
    'SYSCOHADA : système minimal de trésorerie (SMT)',
  ),
  framework: 'SYSCOHADA',
  accounts: NORMAL_ACCOUNTS.filter((item) => !NOT_IN_SMT.has(item.code)),
};

/**
 * The costs owners often pay before a business opens (ADR 0143). SYSCOHADA
 * révisé no longer keeps set-up costs as an asset: each is an expense by
 * its nature when it is paid. Equipment is an asset. A first stock goes to
 * purchases, as under the periodic method, and not to 311: the Stock
 * product keeps that balance with its quantities.
 */
const CM_STARTING_COSTS = [
  {
    key: 'registration',
    name: localizedText(
      'Registration and stamp duties',
      "Droits d'enregistrement et de timbre",
    ),
    hint: localizedText(
      'Registering the statutes, stamps',
      'Enregistrement des statuts, timbres',
    ),
    accountCode: '6468',
  },
  {
    key: 'legal',
    name: localizedText(
      'Notary and legal fees',
      'Frais de notaire et honoraires',
    ),
    hint: localizedText(
      'Notary, lawyer, accountant',
      'Notaire, avocat, expert-comptable',
    ),
    accountCode: '6324',
  },
  {
    key: 'licences',
    name: localizedText('Business licence (patente)', 'Patente et licences'),
    hint: localizedText(
      'The patente and other licences',
      'La patente et les autres licences',
    ),
    accountCode: '6412',
  },
  {
    key: 'equipment',
    name: localizedText('Equipment and furniture', 'Matériel et mobilier'),
    hint: localizedText(
      'Bought for the business, to keep',
      "Acheté pour l'entreprise, pour durer",
    ),
    accountCode: '244',
  },
  {
    key: 'stock',
    name: localizedText(
      'First stock of goods',
      'Premier stock de marchandises',
    ),
    hint: localizedText(
      'Goods bought to resell',
      'Marchandises achetées pour être revendues',
    ),
    accountCode: '6011',
  },
];

export const CM_CHART: PackChart = {
  templates: [SYSCOHADA_NORMAL, SYSCOHADA_SMT],
  startingCosts: CM_STARTING_COSTS,
  // A SYSCOHADA code starts with its class digit and has at least two digits.
  codePattern: /^[1-9]\d+$/,
  revaluation: {
    trade: ['AR', 'AP'],
    financial: ['BANK', 'CASH', 'MOBILE_MONEY'],
    loans: [],
    owed: 'conversion_difference',
    notRevalued: [{ subtype: 'BORROWINGS', reason: 'spread_over_term' }],
    source:
      'AUDCIF 2017 Art. 54 (receivables and payables to 478/479, a provision for a probable loss), ' +
      'Art. 58 (cash to 676/776), Art. 56 (loans over a year spread over their term: not revalued yet); ' +
      "OHADA guide d'application, Ch. 22 and Applications 84 and 86 (ADR 0118)",
  },
  requiredRoles: {
    core: [
      'cash.main',
      'bank.main',
      'mobile_money.main',
      'equity.retained_earnings',
      'equity.current_year_result',
      // Where the owners' money goes, by who owns the business (ADR 0142).
      'equity.capital',
      'equity.owner_capital',
      'equity.owner_account',
      'shareholders.current_account',
      'fx.gain.trade',
      'fx.loss.trade',
      'fx.gain.financial',
      'fx.loss.financial',
      'fx.unrealised.loss.receivables',
      'fx.unrealised.loss.payables',
      'fx.unrealised.gain.receivables',
      'fx.unrealised.gain.payables',
      'fx.loss.provision',
      'fx.loss.provision.charge',
      'rounding.difference',
      'inter_branch.clearing',
    ],
    sales: [
      'ar.trade',
      'customer_advances',
      'income.sales.goods',
      'income.sales.services',
      'income.other.forfeited_deposits',
      'income.sales.freight',
      'income.sales.rebates',
      'expense.sales.transport',
      'expense.discounts_allowed',
      'vat.output',
    ],
    purchases: [
      'ap.trade',
      'supplier_advances',
      'expense.purchases.goods',
      'expense.purchases.freight',
      'expense.purchases.rebates',
      'income.discounts_received',
      'vat.input',
    ],
    inventory: ['inventory.goods', 'expense.cogs'],
    tax: ['vat.payable', 'vat.credit'],
  },
};
