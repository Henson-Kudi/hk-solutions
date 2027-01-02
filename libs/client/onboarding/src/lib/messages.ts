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
