import { defineCatalogs } from '@hk/client/i18n';

/**
 * The words of setting a business up (row 4.3), under "onboarding.", and
 * core's refusals of it under "problem.<code>". Arabic comes later, with
 * the other catalogs.
 */
export const ONBOARDING_MESSAGES = defineCatalogs({
  en: {
    'onboarding.steps': 'Setting up your business',
    'onboarding.step.company': 'Company',
    'onboarding.step.role': 'Your role',
    'onboarding.step.start': 'Starting point',
    'onboarding.step.money': 'Where your money is',
    'onboarding.step.starting': 'Starting money',
    'onboarding.step.setup': 'Business setup',
    'onboarding.step.products': 'Products',
    'onboarding.note':
      'About two minutes. Everything you skip waits for you as a task on Home.',
    'onboarding.continue': 'Continue',
    'onboarding.retry': 'Try again',

    'onboarding.security.title': 'First, secure your account',
    'onboarding.security.body':
      'A business’s owner signs in with more than a password. Add a passkey or an authenticator app, then tell us about the business.',
    'onboarding.security.failed':
      'We couldn’t check how your account is secured.',

    'onboarding.company.title': 'Tell us about your business',
    'onboarding.company.description':
      'This sets your chart of accounts, taxes and documents for {country}.',
    'onboarding.company.name': 'Business name',
    'onboarding.company.nameHint':
      'As it appears on your registration. You can add a trading name later.',
    'onboarding.company.country': 'Country',
    'onboarding.company.countryHint': 'It can’t be changed later.',
    'onboarding.company.legalForm': 'Legal form',
    'onboarding.company.choose': 'Choose',
    'onboarding.company.yearStarts': 'Fiscal year starts in',
    'onboarding.company.yearEnds': 'It ends at the close of {month}.',
    'onboarding.company.currency':
      'Your books are kept in {currency}. You can still invoice and pay in other currencies.',
    'onboarding.company.more': 'Add registration numbers now',
    'onboarding.company.fewer': 'Hide registration numbers',
    'onboarding.company.moreHint':
      'Optional for now. The ones an invoice needs are asked for before your first invoice.',
    'onboarding.company.numberInvalid': 'Check this number.',
    'onboarding.company.sharedTitle':
      'Another of your businesses has these details',
    'onboarding.company.sharedLine': '{field}: {business}',
    'onboarding.company.sharedBody':
      'That’s fine for two branches of one company. If it’s a mistake, correct it; otherwise continue.',
    'onboarding.company.continueAnyway': 'Continue anyway',

    'onboarding.role.title': 'What do you do in this business?',
    'onboarding.role.description':
      'We’ll arrange Home and your first tasks around it. It doesn’t change what you can do.',
    'onboarding.role.owner': 'I own it',
    'onboarding.role.owner.body':
      'Sales, cash and what needs your decision, at a glance.',
    'onboarding.role.accountant': 'I keep the books',
    'onboarding.role.accountant.body':
      'Journals, reconciliations and the period close.',
    'onboarding.role.manager': 'I run it day to day',
    'onboarding.role.manager.body': 'Tills, stock, staff and today’s sales.',
    'onboarding.role.other': 'Something else',
    'onboarding.role.other.body': 'A plain Home you arrange yourself.',
    'onboarding.role.failed': 'We couldn’t save your choice. Try again.',

    'onboarding.back': 'Back',

    'onboarding.start.title': 'Where are you starting from?',
    'onboarding.start.description':
      'This decides how we set up your books on their first day.',
    'onboarding.start.new': 'A new business',
    'onboarding.start.new.body':
      'Nothing recorded yet. Next we’ll ask for the money you put in and the first costs you paid yourself, such as registration.',
    'onboarding.start.existing': 'An existing business, moving to HK Solutions',
    'onboarding.start.existing.body':
      'You’ve been trading. Type the balances from your last day in your old books. Importing from other software comes later.',
    'onboarding.start.existing.note':
      'You enter opening balances once, as of your last day in the old system. After that, each year carries over by itself.',

    'onboarding.money.title': 'Where does your money go?',
    'onboarding.money.description':
      'Add the bank accounts, mobile money wallets and cash tills the business uses.',
    'onboarding.money.list': 'Where the business keeps its money',
    'onboarding.money.empty':
      'Nothing added yet. Add each place the business keeps money.',
    'onboarding.money.kind.bank': 'Bank account',
    'onboarding.money.kind.mobile_money': 'Mobile money',
    'onboarding.money.kind.cash': 'Cash till',
    'onboarding.money.add.bank': 'Add a bank account',
    'onboarding.money.add.mobile_money': 'Add a wallet',
    'onboarding.money.add.cash': 'Add a cash till',
    'onboarding.money.balance.new': 'Set in the next step',
    'onboarding.money.balance.existing': 'Set with your balances',
    'onboarding.money.note.new':
      'Next you’ll say which of these your capital went into. Bank feeds and statement uploads are set up later, from each account.',
    'onboarding.money.note.existing':
      'Next you’ll type what each of these held on your last day in the old books. Bank feeds and statement uploads are set up later, from each account.',
    'onboarding.money.edit': 'Edit',
    'onboarding.money.editNamed': 'Edit {name}',
    'onboarding.money.rename': 'Rename {name}',
    'onboarding.money.name': 'Name',
    'onboarding.money.name.bank': 'Bank and account',
    'onboarding.money.name.bankHint':
      'As you’d say it: “City Bank, current account”.',
    'onboarding.money.name.cash': 'Name of the till',
    'onboarding.money.name.cashHint': 'Where it is: “Till, market stall”.',
    'onboarding.money.service': 'Service',
    'onboarding.money.label': 'Which wallet (optional)',
    'onboarding.money.labelHint': 'To tell two apart: “Shop phone”.',
    'onboarding.money.save': 'Save',
    'onboarding.money.cancel': 'Cancel',
    'onboarding.money.full':
      'There is no room left for another one of these in your chart. Add it later from the chart of accounts.',
    'onboarding.money.failed': 'We couldn’t load your accounts.',
    'problem.ACCOUNTS_CHANGED_MEANWHILE':
      'Someone changed this account meanwhile. Check the name and try again.',
    'problem.ACCOUNTS_CODE_TAKEN':
      'That account number was just taken. Try again to use the next one.',

    'onboarding.starting.title': 'Your starting money',
    'onboarding.starting.description':
      'What the owners put in to start the business, and the costs they paid themselves to set it up. This gives your books their first balances.',
    'onboarding.starting.date': 'When the money came in',
    'onboarding.starting.dateHint':
      'The day the capital was paid in. Today or an earlier day.',
    'onboarding.starting.capital': 'Capital brought in',
    'onboarding.starting.capitalHint':
      'The money the owners put in, and where it went. Split it if part went to the bank and part into the till.',
    'onboarding.starting.paidInto': 'Paid into',
    'onboarding.starting.amount': 'Amount',
    'onboarding.starting.addCapital': 'Add another account',
    'onboarding.starting.noMoneyAccounts':
      'Add a bank account, wallet or cash till in the last step to record capital.',
    'onboarding.starting.costs': 'Costs the owners paid',
    'onboarding.starting.costsHint':
      'Set-up costs paid from the owners’ own pockets. The business owes them back.',
    'onboarding.starting.what': 'What it was for',
    'onboarding.starting.other': 'Something else',
    'onboarding.starting.account': 'Account',
    'onboarding.starting.addCost': 'Add a cost',
    'onboarding.starting.remove': 'Remove',
    'onboarding.starting.removeCapital': 'Remove capital line {n}',
    'onboarding.starting.removeCost': 'Remove cost {n}',
    'onboarding.starting.sameAccount':
      'Already listed above. Add the amounts together on one line.',
    'onboarding.starting.nothing':
      'Add the capital or a cost, or skip this step for now.',
    'onboarding.starting.records': 'What this records',
    'onboarding.starting.moneyIn': 'Money in',
    'onboarding.starting.ownersCapital': 'The owners’ capital',
    'onboarding.starting.cost': 'Cost',
    'onboarding.starting.owed': 'Owed back to the owners',
    'onboarding.starting.skip': 'Skip for now',
    'onboarding.starting.recorded': 'Recorded on {date}',
    'onboarding.starting.recordedBody':
      'You can change these figures once. After that, a correction is made as an ordinary entry.',
    'onboarding.starting.final': 'Recorded on {date}, and already changed once',
    'onboarding.starting.finalBody':
      'A further correction is made as an ordinary entry, from the books.',
    'onboarding.starting.failed': 'We couldn’t load your starting money.',
    'problem.LEDGER_STARTING_MONEY_INVALID':
      'These figures couldn’t be recorded. Check the date, the accounts and the amounts.',
    'problem.LEDGER_STARTING_MONEY_EXISTS':
      'Someone recorded the starting money meanwhile. Here it is; change it if you need to.',
    'problem.LEDGER_STARTING_MONEY_NOT_REPLACEABLE':
      'The starting money has already been changed once. A further correction is made as an ordinary entry.',

    'onboarding.products.title': 'Choose your products',
    'onboarding.products.description':
      'Add or remove products any time. You pay only for what’s switched on.',
    'onboarding.products.choose': 'Choose what you need',
    'onboarding.products.alwaysOn': 'Always on',
    'onboarding.products.beta': 'Beta',
    'onboarding.products.neededBy': 'Needed by {products}',
    'onboarding.products.needed':
      '{product} is needed by {products}. To remove it, untick those first.',
    'onboarding.products.plan': 'Your plan',
    'onboarding.products.cycle': 'Billing',
    'onboarding.products.monthly': 'Monthly',
    'onboarding.products.yearly': 'Yearly',
    'onboarding.products.none': 'No product chosen yet.',
    'onboarding.products.count':
      '{count, plural, one {# product} other {# products}}: {products}',
    'onboarding.products.perMonth': 'Per month',
    'onboarding.products.perYear': 'Per year',
    'onboarding.products.yearlySaving':
      '{months, plural, one {# month} other {# months}} free each year',
    'onboarding.products.trial':
      'Free for {days} days. We’ll remind you before the trial ends, and you can change products before paying.',
    'onboarding.products.noTrial':
      'Your first payment is asked for once you start.',
    'onboarding.products.quoteFailed': 'We couldn’t work out the price.',
    'onboarding.products.chooseOne': 'Choose at least one product.',
    'onboarding.products.startFailed':
      'We couldn’t start your products. Try again.',
    'onboarding.products.startTrial': 'Start my free trial',
    'onboarding.products.start': 'Start using HK Solutions',
    'onboarding.products.failed': 'We couldn’t load the products.',
    'onboarding.products.notSold':
      'HK isn’t sold in your country yet, so there are no products to choose.',
    'onboarding.product.core': 'Core',
    'onboarding.product.core.text':
      'Your books, contacts, items, documents and reports.',
    'onboarding.product.accounting': 'Accounting',
    'onboarding.product.accounting.text':
      'Journals, period close, statutory reports and your accountant’s access.',
    'onboarding.product.sales': 'Invoicing & Sales',
    'onboarding.product.sales.text':
      'Quotes, invoices, receipts, payments and reminders.',
    'onboarding.product.purchases': 'Purchases & Expenses',
    'onboarding.product.purchases.text':
      'Orders, bills and expenses, with their receipts.',
    'onboarding.product.tax': 'Tax',
    'onboarding.product.tax.text': 'VAT returns and filing deadlines.',
    'onboarding.product.banking': 'Banking',
    'onboarding.product.banking.text':
      'Statements, reconciliation and transfers.',
    'onboarding.product.inventory': 'Inventory',
    'onboarding.product.inventory.text':
      'Stock in each branch and warehouse, transfers and counts.',
    'onboarding.product.pos': 'Point of sale',
    'onboarding.product.pos.text':
      'Tills that keep selling offline, with cash sessions.',
    'onboarding.product.storefront': 'Online shop',
    'onboarding.product.storefront.text':
      'Sell online with self-checkout and pre-orders.',
    'onboarding.product.hr': 'HR',
    'onboarding.product.hr.text': 'Employees, contracts, leave and attendance.',
    'onboarding.product.payroll': 'Payroll',
    'onboarding.product.payroll.text':
      'Payslips, contributions and salary payments.',
    'onboarding.product.assets': 'Fixed assets',
    'onboarding.product.assets.text':
      'A register of equipment, with its depreciation.',
    'onboarding.product.projects': 'Projects',
    'onboarding.product.projects.text':
      'Budgets, time and profit for each project.',
    'onboarding.product.crm': 'CRM',
    'onboarding.product.crm.text': 'Leads, deals and follow-ups.',
    'onboarding.product.budgeting': 'Budgeting',
    'onboarding.product.budgeting.text':
      'Budgets for each account, against what happened.',
    'onboarding.product.multi_business': 'Several businesses',
    'onboarding.product.multi_business.text':
      'Reports across the businesses of your account.',
    'problem.BILLING_PRICE_BOOK_NOT_FOUND':
      'HK isn’t sold in your country yet, so there are no products to choose.',
    'problem.BILLING_PRODUCT_NOT_OFFERED':
      'One of these products isn’t offered to your business. Reload the page and choose again.',
    'problem.BILLING_REQUIREMENT_MISSING':
      'A product you chose needs another one. Tick it and try again.',
    'onboarding.step.opening': 'Opening balances',
    'onboarding.opening.title': 'Your opening balances',
    'onboarding.opening.description':
      'Copy the closing figures from your old records: a notebook, a spreadsheet or other software. HK starts the day after.',
    'onboarding.opening.lastDay': 'Your last day in your old records',
    'onboarding.opening.lastDayHint': 'HK starts on {first}.',
    'onboarding.opening.money': 'Your money',
    'onboarding.opening.moneyHint':
      'What each account and till held at the end of that day. Leave a box empty for nothing.',
    'onboarding.opening.noMoneyAccounts':
      'Add your bank accounts, wallets and tills in the last step to enter what they hold.',
    'onboarding.opening.stock': 'Stock',
    'onboarding.opening.stockHint': 'What the goods you hold cost you.',
    'onboarding.opening.equipment': 'Equipment',
    'onboarding.opening.equipmentHint':
      'Furniture, machines, vehicles: what they are worth now.',
    'onboarding.opening.loans': 'Loans',
    'onboarding.opening.loansHint': 'What the business still has to repay.',
    'onboarding.opening.other': 'Other balances',
    'onboarding.opening.otherHint':
      'Taxes owed, deposits, anything else your records show. Customers and suppliers come later, with their names.',
    'onboarding.opening.account': 'Account',
    'onboarding.opening.amount': 'Amount',
    'onboarding.opening.add.stock': 'Add stock',
    'onboarding.opening.add.equipment': 'Add equipment',
    'onboarding.opening.add.loans': 'Add a loan',
    'onboarding.opening.add.other': 'Add a balance',
    'onboarding.opening.remove': 'Remove',
    'onboarding.opening.removeRow': 'Remove {part} line {n}',
    'onboarding.opening.capital': 'The owners’ capital',
    'onboarding.opening.capitalHint':
      'What the owners put into the business over the years.',
    'onboarding.opening.yearSoFar': 'This year so far',
    'onboarding.opening.yearSoFarHint':
      'Your fiscal year started before {first}. Give its totals up to your last day, so this year’s profit is whole.',
    'onboarding.opening.sales': 'Sales so far this year',
    'onboarding.opening.costs': 'Costs so far this year',
    'onboarding.opening.recordedOn': 'Recorded on {account}',
    'onboarding.opening.own': 'What you own',
    'onboarding.opening.owe': 'What you owe, and the owners’ capital',
    'onboarding.opening.result': 'Profit this year so far',
    'onboarding.opening.kept': 'Profit kept from earlier years',
    'onboarding.opening.keptHint':
      'What is left, so both sides balance. Check it against your last accounts if you have them.',
    'onboarding.opening.summary': 'How it balances',
    'onboarding.opening.sameAccount':
      'Already listed. Add the amounts together on one line.',
    'onboarding.opening.nothing':
      'Enter at least one balance, or skip this step for now.',
    'onboarding.opening.skip': 'Skip for now',
    'onboarding.opening.recorded': 'Recorded as of {date}',
    'onboarding.opening.recordedBody':
      'You can change these figures once, when your final accounts arrive. After that, a correction is made as an ordinary entry.',
    'onboarding.opening.final':
      'Recorded as of {date}, and already changed once',
    'onboarding.opening.finalBody':
      'A further correction is made as an ordinary entry, from the books.',
    'onboarding.opening.failed': 'We couldn’t load your opening balances.',
    'problem.LEDGER_OPENING_INVALID':
      'These balances couldn’t be recorded. Check the date and the figures. If you recorded sales already, date your last day before them.',
    'problem.LEDGER_OPENING_BALANCES_EXIST':
      'Someone recorded opening balances meanwhile. Here they are; change them if you need to.',
    'problem.LEDGER_OPENING_NOT_REPLACEABLE':
      'The opening balances have already been changed once. A further correction is made as an ordinary entry.',

    'problem.TENANCY_REGISTRATION_INVALID': 'Check the registration details.',
    'problem.TENANCY_TENANT_LIMIT':
      'You own as many accounts as are allowed. Add the business to one of them.',
    'problem.TENANCY_BUSINESS_LIMIT':
      'This account has as many businesses as are allowed.',
    'problem.IDENTITY_STRONG_FACTOR_REQUIRED':
      'Secure your account with a passkey or an authenticator app first.',
  },
  fr: {
    'onboarding.steps': 'Configuration de votre entreprise',
    'onboarding.step.company': 'Entreprise',
    'onboarding.step.role': 'Votre rôle',
    'onboarding.step.start': 'Point de départ',
    'onboarding.step.money': 'Où est votre argent',
    'onboarding.step.starting': 'Argent de départ',
    'onboarding.step.setup': 'Mise en place',
    'onboarding.step.products': 'Produits',
    'onboarding.note':
      'Environ deux minutes. Tout ce que vous passez vous attend comme tâche sur l’accueil.',
    'onboarding.continue': 'Continuer',
    'onboarding.retry': 'Réessayer',

    'onboarding.security.title': 'D’abord, sécurisez votre compte',
    'onboarding.security.body':
      'Le propriétaire d’une entreprise se connecte avec plus qu’un mot de passe. Ajoutez une clé d’accès ou une application d’authentification, puis parlez-nous de l’entreprise.',
    'onboarding.security.failed':
      'Impossible de vérifier la sécurité de votre compte.',

    'onboarding.company.title': 'Parlez-nous de votre entreprise',
    'onboarding.company.description':
      'Cela définit votre plan comptable, vos taxes et vos documents pour : {country}.',
    'onboarding.company.name': 'Nom de l’entreprise',
    'onboarding.company.nameHint':
      'Tel qu’il figure sur votre immatriculation. Vous pourrez ajouter un nom commercial plus tard.',
    'onboarding.company.country': 'Pays',
    'onboarding.company.countryHint': 'Il ne pourra plus être modifié.',
    'onboarding.company.legalForm': 'Forme juridique',
    'onboarding.company.choose': 'Choisir',
    'onboarding.company.yearStarts': 'L’exercice commence en',
    'onboarding.company.yearEnds': 'Il se termine à la fin du mois : {month}.',
    'onboarding.company.currency':
      'Votre comptabilité est tenue en {currency}. Vous pouvez toujours facturer et payer dans d’autres devises.',
    'onboarding.company.more':
      'Ajouter les numéros d’immatriculation maintenant',
    'onboarding.company.fewer': 'Masquer les numéros d’immatriculation',
    'onboarding.company.moreHint':
      'Facultatif pour l’instant. Ceux dont une facture a besoin sont demandés avant votre première facture.',
    'onboarding.company.numberInvalid': 'Vérifiez ce numéro.',
    'onboarding.company.sharedTitle':
      'Une autre de vos entreprises a ces informations',
    'onboarding.company.sharedLine': '{field} : {business}',
    'onboarding.company.sharedBody':
      'C’est normal pour deux établissements d’une même société. Si c’est une erreur, corrigez-la ; sinon, continuez.',
    'onboarding.company.continueAnyway': 'Continuer quand même',

    'onboarding.role.title': 'Que faites-vous dans cette entreprise ?',
    'onboarding.role.description':
      'Nous organisons l’accueil et vos premières tâches en conséquence. Cela ne change pas ce que vous pouvez faire.',
    'onboarding.role.owner': 'J’en suis propriétaire',
    'onboarding.role.owner.body':
      'Ventes, trésorerie et ce qui attend votre décision, d’un coup d’œil.',
    'onboarding.role.accountant': 'Je tiens la comptabilité',
    'onboarding.role.accountant.body':
      'Journaux, rapprochements et clôture de période.',
    'onboarding.role.manager': 'Je la gère au quotidien',
    'onboarding.role.manager.body':
      'Caisses, stock, personnel et ventes du jour.',
    'onboarding.role.other': 'Autre chose',
    'onboarding.role.other.body':
      'Un accueil simple que vous organisez vous-même.',
    'onboarding.role.failed':
      'Impossible d’enregistrer votre choix. Réessayez.',

    'onboarding.back': 'Retour',

    'onboarding.start.title': 'D’où partez-vous ?',
    'onboarding.start.description':
      'Cela décide comment nous préparons votre comptabilité pour son premier jour.',
    'onboarding.start.new': 'Une nouvelle entreprise',
    'onboarding.start.new.body':
      'Rien n’est encore enregistré. Nous vous demanderons ensuite l’argent apporté et les premiers frais payés vous-même, comme l’immatriculation.',
    'onboarding.start.existing':
      'Une entreprise existante, qui passe à HK Solutions',
    'onboarding.start.existing.body':
      'Vous êtes déjà en activité. Saisissez les soldes de votre dernier jour dans l’ancienne comptabilité. L’import depuis d’autres logiciels viendra plus tard.',
    'onboarding.start.existing.note':
      'Vous saisissez les soldes d’ouverture une seule fois, à votre dernier jour dans l’ancien système. Ensuite, chaque exercice se reporte tout seul.',

    'onboarding.money.title': 'Où va votre argent ?',
    'onboarding.money.description':
      'Ajoutez les comptes bancaires, portefeuilles de monnaie mobile et caisses de l’entreprise.',
    'onboarding.money.list': 'Où l’entreprise garde son argent',
    'onboarding.money.empty':
      'Rien pour l’instant. Ajoutez chaque endroit où l’entreprise garde de l’argent.',
    'onboarding.money.kind.bank': 'Compte bancaire',
    'onboarding.money.kind.mobile_money': 'Monnaie mobile',
    'onboarding.money.kind.cash': 'Caisse',
    'onboarding.money.add.bank': 'Ajouter un compte bancaire',
    'onboarding.money.add.mobile_money': 'Ajouter un portefeuille',
    'onboarding.money.add.cash': 'Ajouter une caisse',
    'onboarding.money.balance.new': 'Fixé à l’étape suivante',
    'onboarding.money.balance.existing': 'Fixé avec vos soldes',
    'onboarding.money.note.new':
      'Ensuite, vous direz sur lequel votre capital a été versé. Les flux bancaires et l’import de relevés se règlent plus tard, depuis chaque compte.',
    'onboarding.money.note.existing':
      'Ensuite, vous saisirez ce que chacun contenait à votre dernier jour dans l’ancienne comptabilité. Les flux bancaires et l’import de relevés se règlent plus tard, depuis chaque compte.',
    'onboarding.money.edit': 'Modifier',
    'onboarding.money.editNamed': 'Modifier {name}',
    'onboarding.money.rename': 'Renommer {name}',
    'onboarding.money.name': 'Nom',
    'onboarding.money.name.bank': 'Banque et compte',
    'onboarding.money.name.bankHint':
      'Comme vous le diriez : « Banque de la Ville, compte courant ».',
    'onboarding.money.name.cash': 'Nom de la caisse',
    'onboarding.money.name.cashHint':
      'Où elle est : « Caisse, étal du marché ».',
    'onboarding.money.service': 'Service',
    'onboarding.money.label': 'Quel portefeuille (facultatif)',
    'onboarding.money.labelHint':
      'Pour en distinguer deux : « Téléphone de la boutique ».',
    'onboarding.money.save': 'Enregistrer',
    'onboarding.money.cancel': 'Annuler',
    'onboarding.money.full':
      'Votre plan comptable n’a plus de place pour un autre compte de ce type. Ajoutez-le plus tard depuis le plan comptable.',
    'onboarding.money.failed': 'Impossible de charger vos comptes.',
    'problem.ACCOUNTS_CHANGED_MEANWHILE':
      'Quelqu’un a modifié ce compte entre-temps. Vérifiez le nom et réessayez.',
    'problem.ACCOUNTS_CODE_TAKEN':
      'Ce numéro de compte vient d’être pris. Réessayez pour utiliser le suivant.',

    'onboarding.starting.title': 'Votre argent de départ',
    'onboarding.starting.description':
      'Ce que les propriétaires ont apporté pour lancer l’entreprise, et les frais de création qu’ils ont payés eux-mêmes. Cela donne à votre comptabilité ses premiers soldes.',
    'onboarding.starting.date': 'Date d’arrivée de l’argent',
    'onboarding.starting.dateHint':
      'Le jour où le capital a été versé. Aujourd’hui ou un jour précédent.',
    'onboarding.starting.capital': 'Capital apporté',
    'onboarding.starting.capitalHint':
      'L’argent apporté par les propriétaires, et où il est allé. Répartissez-le si une partie est à la banque et une partie en caisse.',
    'onboarding.starting.paidInto': 'Versé sur',
    'onboarding.starting.amount': 'Montant',
    'onboarding.starting.addCapital': 'Ajouter un autre compte',
    'onboarding.starting.noMoneyAccounts':
      'Ajoutez un compte bancaire, un portefeuille ou une caisse à l’étape précédente pour saisir le capital.',
    'onboarding.starting.costs': 'Frais payés par les propriétaires',
    'onboarding.starting.costsHint':
      'Les frais de création payés de la poche des propriétaires. L’entreprise les leur doit.',
    'onboarding.starting.what': 'Nature des frais',
    'onboarding.starting.other': 'Autre chose',
    'onboarding.starting.account': 'Compte',
    'onboarding.starting.addCost': 'Ajouter des frais',
    'onboarding.starting.remove': 'Retirer',
    'onboarding.starting.removeCapital': 'Retirer la ligne de capital {n}',
    'onboarding.starting.removeCost': 'Retirer les frais {n}',
    'onboarding.starting.sameAccount':
      'Déjà indiqué plus haut. Additionnez les montants sur une seule ligne.',
    'onboarding.starting.nothing':
      'Ajoutez le capital ou des frais, ou passez cette étape pour l’instant.',
    'onboarding.starting.records': 'Ce qui sera enregistré',
    'onboarding.starting.moneyIn': 'Argent reçu',
    'onboarding.starting.ownersCapital': 'Le capital des propriétaires',
    'onboarding.starting.cost': 'Frais',
    'onboarding.starting.owed': 'Dû aux propriétaires',
    'onboarding.starting.skip': 'Passer pour l’instant',
    'onboarding.starting.recorded': 'Enregistré le {date}',
    'onboarding.starting.recordedBody':
      'Vous pouvez modifier ces montants une fois. Ensuite, une correction se fait par une écriture ordinaire.',
    'onboarding.starting.final':
      'Enregistré le {date}, et déjà modifié une fois',
    'onboarding.starting.finalBody':
      'Toute autre correction se fait par une écriture ordinaire, depuis la comptabilité.',
    'onboarding.starting.failed':
      'Impossible de charger votre argent de départ.',
    'problem.LEDGER_STARTING_MONEY_INVALID':
      'Ces montants n’ont pas pu être enregistrés. Vérifiez la date, les comptes et les montants.',
    'problem.LEDGER_STARTING_MONEY_EXISTS':
      'Quelqu’un a enregistré l’argent de départ entre-temps. Le voici ; modifiez-le si besoin.',
    'problem.LEDGER_STARTING_MONEY_NOT_REPLACEABLE':
      'L’argent de départ a déjà été modifié une fois. Toute autre correction se fait par une écriture ordinaire.',

    'onboarding.products.title': 'Choisissez vos produits',
    'onboarding.products.description':
      'Ajoutez ou retirez des produits à tout moment. Vous ne payez que ce qui est activé.',
    'onboarding.products.choose': 'Choisissez ce qu’il vous faut',
    'onboarding.products.alwaysOn': 'Toujours inclus',
    'onboarding.products.beta': 'Bêta',
    'onboarding.products.neededBy': 'Requis par {products}',
    'onboarding.products.needed':
      '{product} est requis par {products}. Pour le retirer, décochez d’abord ceux-ci.',
    'onboarding.products.plan': 'Votre formule',
    'onboarding.products.cycle': 'Facturation',
    'onboarding.products.monthly': 'Mensuelle',
    'onboarding.products.yearly': 'Annuelle',
    'onboarding.products.none': 'Aucun produit choisi pour l’instant.',
    'onboarding.products.count':
      '{count, plural, one {# produit} other {# produits}} : {products}',
    'onboarding.products.perMonth': 'Par mois',
    'onboarding.products.perYear': 'Par an',
    'onboarding.products.yearlySaving':
      '{months, plural, one {# mois offert} other {# mois offerts}} chaque année',
    'onboarding.products.trial':
      'Gratuit pendant {days} jours. Nous vous préviendrons avant la fin de l’essai, et vous pourrez changer de produits avant de payer.',
    'onboarding.products.noTrial':
      'Le premier paiement vous est demandé dès le départ.',
    'onboarding.products.quoteFailed': 'Nous n’avons pas pu calculer le prix.',
    'onboarding.products.chooseOne': 'Choisissez au moins un produit.',
    'onboarding.products.startFailed':
      'Nous n’avons pas pu activer vos produits. Réessayez.',
    'onboarding.products.startTrial': 'Commencer mon essai gratuit',
    'onboarding.products.start': 'Commencer avec HK Solutions',
    'onboarding.products.failed': 'Nous n’avons pas pu charger les produits.',
    'onboarding.products.notSold':
      'HK n’est pas encore vendu dans votre pays : aucun produit à choisir.',
    'onboarding.product.core': 'Socle',
    'onboarding.product.core.text':
      'Vos comptes, contacts, articles, documents et rapports.',
    'onboarding.product.accounting': 'Comptabilité',
    'onboarding.product.accounting.text':
      'Écritures, clôtures, états financiers et accès de votre comptable.',
    'onboarding.product.sales': 'Facturation et ventes',
    'onboarding.product.sales.text':
      'Devis, factures, reçus, paiements et relances.',
    'onboarding.product.purchases': 'Achats et dépenses',
    'onboarding.product.purchases.text':
      'Commandes, factures fournisseurs et dépenses, avec leurs justificatifs.',
    'onboarding.product.tax': 'Fiscalité',
    'onboarding.product.tax.text': 'Déclarations de TVA et échéances.',
    'onboarding.product.banking': 'Banque',
    'onboarding.product.banking.text': 'Relevés, rapprochement et virements.',
    'onboarding.product.inventory': 'Stock',
    'onboarding.product.inventory.text':
      'Le stock de chaque agence et entrepôt, transferts et inventaires.',
    'onboarding.product.pos': 'Caisse',
    'onboarding.product.pos.text':
      'Des caisses qui vendent même hors ligne, avec leurs sessions.',
    'onboarding.product.storefront': 'Boutique en ligne',
    'onboarding.product.storefront.text':
      'Vendez en ligne, avec paiement en ligne et précommandes.',
    'onboarding.product.hr': 'RH',
    'onboarding.product.hr.text': 'Employés, contrats, congés et présences.',
    'onboarding.product.payroll': 'Paie',
    'onboarding.product.payroll.text':
      'Bulletins de paie, cotisations et versement des salaires.',
    'onboarding.product.assets': 'Immobilisations',
    'onboarding.product.assets.text':
      'Le registre des équipements et leurs amortissements.',
    'onboarding.product.projects': 'Projets',
    'onboarding.product.projects.text':
      'Budget, temps et marge de chaque projet.',
    'onboarding.product.crm': 'CRM',
    'onboarding.product.crm.text':
      'Prospects, affaires et relances commerciales.',
    'onboarding.product.budgeting': 'Budgets',
    'onboarding.product.budgeting.text':
      'Des budgets par compte, comparés au réalisé.',
    'onboarding.product.multi_business': 'Plusieurs entreprises',
    'onboarding.product.multi_business.text':
      'Des rapports sur toutes les entreprises de votre compte.',
    'problem.BILLING_PRICE_BOOK_NOT_FOUND':
      'HK n’est pas encore vendu dans votre pays : aucun produit à choisir.',
    'problem.BILLING_PRODUCT_NOT_OFFERED':
      'Un de ces produits n’est pas proposé à votre entreprise. Rechargez la page et choisissez à nouveau.',
    'problem.BILLING_REQUIREMENT_MISSING':
      'Un produit choisi en demande un autre. Cochez-le et réessayez.',
    'onboarding.step.opening': 'Soldes d’ouverture',
    'onboarding.opening.title': 'Vos soldes d’ouverture',
    'onboarding.opening.description':
      'Recopiez les soldes de clôture de vos anciens registres : cahier, tableur ou autre logiciel. HK commence le lendemain.',
    'onboarding.opening.lastDay':
      'Votre dernier jour dans vos anciens registres',
    'onboarding.opening.lastDayHint': 'HK commence le {first}.',
    'onboarding.opening.money': 'Votre argent',
    'onboarding.opening.moneyHint':
      'Ce que chaque compte et chaque caisse contenait à la fin de ce jour. Laissez vide s’il n’y avait rien.',
    'onboarding.opening.noMoneyAccounts':
      'Ajoutez vos comptes bancaires, portefeuilles et caisses à l’étape précédente pour saisir leur solde.',
    'onboarding.opening.stock': 'Stock',
    'onboarding.opening.stockHint':
      'Ce que les marchandises en stock vous ont coûté.',
    'onboarding.opening.equipment': 'Matériel',
    'onboarding.opening.equipmentHint':
      'Mobilier, machines, véhicules : ce qu’ils valent aujourd’hui.',
    'onboarding.opening.loans': 'Emprunts',
    'onboarding.opening.loansHint':
      'Ce que l’entreprise doit encore rembourser.',
    'onboarding.opening.other': 'Autres soldes',
    'onboarding.opening.otherHint':
      'Impôts dus, cautions, tout autre solde de vos registres. Les clients et fournisseurs viendront plus tard, avec leur nom.',
    'onboarding.opening.account': 'Compte',
    'onboarding.opening.amount': 'Montant',
    'onboarding.opening.add.stock': 'Ajouter du stock',
    'onboarding.opening.add.equipment': 'Ajouter du matériel',
    'onboarding.opening.add.loans': 'Ajouter un emprunt',
    'onboarding.opening.add.other': 'Ajouter un solde',
    'onboarding.opening.remove': 'Retirer',
    'onboarding.opening.removeRow': 'Retirer la ligne {n} de {part}',
    'onboarding.opening.capital': 'Le capital des propriétaires',
    'onboarding.opening.capitalHint':
      'Ce que les propriétaires ont apporté à l’entreprise au fil des années.',
    'onboarding.opening.yearSoFar': 'Cette année jusqu’ici',
    'onboarding.opening.yearSoFarHint':
      'Votre exercice a commencé avant le {first}. Indiquez ses totaux jusqu’à votre dernier jour, pour que le résultat de l’année soit complet.',
    'onboarding.opening.sales': 'Ventes de l’année jusqu’ici',
    'onboarding.opening.costs': 'Charges de l’année jusqu’ici',
    'onboarding.opening.recordedOn': 'Enregistré sur {account}',
    'onboarding.opening.own': 'Ce que vous possédez',
    'onboarding.opening.owe':
      'Ce que vous devez, et le capital des propriétaires',
    'onboarding.opening.result': 'Résultat de l’année jusqu’ici',
    'onboarding.opening.kept': 'Résultats des années précédentes conservés',
    'onboarding.opening.keptHint':
      'Ce qui reste, pour que les deux côtés s’équilibrent. Comparez avec vos derniers comptes si vous les avez.',
    'onboarding.opening.summary': 'L’équilibre',
    'onboarding.opening.sameAccount':
      'Déjà indiqué. Additionnez les montants sur une seule ligne.',
    'onboarding.opening.nothing':
      'Saisissez au moins un solde, ou passez cette étape pour l’instant.',
    'onboarding.opening.skip': 'Passer pour l’instant',
    'onboarding.opening.recorded': 'Enregistrés au {date}',
    'onboarding.opening.recordedBody':
      'Vous pouvez modifier ces montants une fois, à l’arrivée de vos comptes définitifs. Ensuite, une correction se fait par une écriture ordinaire.',
    'onboarding.opening.final':
      'Enregistrés au {date}, et déjà modifiés une fois',
    'onboarding.opening.finalBody':
      'Toute autre correction se fait par une écriture ordinaire, depuis la comptabilité.',
    'onboarding.opening.failed':
      'Impossible de charger vos soldes d’ouverture.',
    'problem.LEDGER_OPENING_INVALID':
      'Ces soldes n’ont pas pu être enregistrés. Vérifiez la date et les montants. Si vous avez déjà enregistré des ventes, choisissez un dernier jour antérieur.',
    'problem.LEDGER_OPENING_BALANCES_EXIST':
      'Quelqu’un a enregistré des soldes d’ouverture entre-temps. Les voici ; modifiez-les si besoin.',
    'problem.LEDGER_OPENING_NOT_REPLACEABLE':
      'Les soldes d’ouverture ont déjà été modifiés une fois. Toute autre correction se fait par une écriture ordinaire.',

    'problem.TENANCY_REGISTRATION_INVALID':
      'Vérifiez les informations d’immatriculation.',
    'problem.TENANCY_TENANT_LIMIT':
      'Vous possédez le nombre maximal de comptes. Ajoutez l’entreprise à l’un d’eux.',
    'problem.TENANCY_BUSINESS_LIMIT':
      'Ce compte a le nombre maximal d’entreprises.',
    'problem.IDENTITY_STRONG_FACTOR_REQUIRED':
      'Sécurisez d’abord votre compte avec une clé d’accès ou une application d’authentification.',
  },
  ar: {},
});
