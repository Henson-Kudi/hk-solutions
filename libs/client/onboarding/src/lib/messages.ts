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
