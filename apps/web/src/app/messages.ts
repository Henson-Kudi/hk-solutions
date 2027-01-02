import { defineCatalogs } from '@hk/client/i18n';

/** The web app's own words, under "web.". */
export const WEB_MESSAGES = defineCatalogs({
  en: {
    'web.starting': 'Opening HK Solutions…',
    'web.starting.retrying': 'Trying to reach HK Solutions again…',
    'web.signedOut.ended': 'You were signed out. Sign in again to continue.',
    'web.notFound.title': 'This page does not exist',
    'web.notFound.body': 'The link may be old. Go back to your businesses.',
    'web.notFound.back': 'Go to my businesses',
    'web.loadFailed.title': 'This did not load',
    'web.loadFailed.body': 'Check your connection, then try again.',
    'web.loadFailed.retry': 'Try again',

    'web.account.label': 'Your account',
    'web.account.businesses': 'All my businesses',
    'web.account.signOut': 'Sign out',

    'web.choose.title': 'Choose a business',
    'web.choose.description':
      '{count, plural, one {You work in one business.} other {You work in # businesses.}} You can switch at any time from the top bar.',
    'web.choose.setup': 'Setup not finished',
    'web.none.title': 'You are not in a business yet',
    'web.none.body':
      'When a business owner invites you, the business appears here. Or start your own.',
    'web.add': 'Add a business',

    'web.setup.title': 'Secure your account first',
    'web.setup.body':
      'Your account opens businesses and their money. Add a passkey or the authenticator app, so a password alone is never enough to get in.',

    'web.role.owner': 'Owner',
    'web.role.manager': 'Manager',
    'web.role.accountant': 'Accountant',
    'web.role.cashier': 'Cashier',
    'web.role.storekeeper': 'Storekeeper',
    'web.role.hr_officer': 'HR officer',
    'web.role.viewer': 'Viewer',
    'web.role.external_accountant': 'External accountant',
    'web.role.other': 'Member',

    'web.nav.home': 'Home',
    'web.nav.money': 'Money',
    'web.nav.books': 'Books',
    'web.nav.sell': 'Sell',
    'web.nav.sales': 'Sales',
    'web.nav.purchases': 'Purchases',
    'web.nav.banking': 'Banking',
    'web.nav.inventory': 'Inventory',
    'web.nav.contacts': 'Contacts',
    'web.nav.accounting': 'Accounting',
    'web.nav.reports': 'Reports',
    'web.nav.tax': 'Tax',
    'web.nav.settings': 'Settings',

    'web.home.description': 'What this business has, and where each stands.',
    'web.home.products': 'Products',
    'web.home.until': 'Until {date}',
    'web.standing.TRIAL': 'Trial',
    'web.standing.ACTIVE': 'Active',
    'web.standing.OVERDUE': 'Payment due',
    'web.standing.READ_ONLY': 'Read only',
    'web.standing.ARCHIVED': 'Archived',

    'web.product.core': 'The essentials',
    'web.product.accounting': 'Accounting',
    'web.product.sales': 'Sales',
    'web.product.purchases': 'Purchases',
    'web.product.tax': 'Tax',
    'web.product.banking': 'Banking',
    'web.product.inventory': 'Inventory',
    'web.product.pos': 'Point of sale',
    'web.product.storefront': 'Online store',
    'web.product.hr': 'People',
    'web.product.payroll': 'Payroll',
    'web.product.assets': 'Fixed assets',
    'web.product.projects': 'Projects',
    'web.product.crm': 'Customer relations',
    'web.product.budgeting': 'Budgets',
    'web.product.multi_business': 'Several businesses',

    'web.section.soon.title': 'Not ready yet',
    'web.section.soon.body':
      'This part of HK Solutions is being built. It will appear here when it is ready.',
    'web.section.locked.title': 'Not in your plan',
    'web.section.locked.body':
      '{product} is not in this business’s plan. The owner can add it.',
    'web.section.readOnly':
      'This business can see {product} but not change it until it is paid for.',
  },
  fr: {
    'web.starting': 'Ouverture de HK Solutions…',
    'web.starting.retrying': 'Nouvelle tentative de connexion à HK Solutions…',
    'web.signedOut.ended':
      'Vous avez été déconnecté. Connectez-vous à nouveau pour continuer.',
    'web.notFound.title': 'Cette page n’existe pas',
    'web.notFound.body':
      'Le lien est peut-être ancien. Revenez à vos entreprises.',
    'web.notFound.back': 'Voir mes entreprises',
    'web.loadFailed.title': 'Le chargement a échoué',
    'web.loadFailed.body': 'Vérifiez votre connexion, puis réessayez.',
    'web.loadFailed.retry': 'Réessayer',

    'web.account.label': 'Votre compte',
    'web.account.businesses': 'Toutes mes entreprises',
    'web.account.signOut': 'Se déconnecter',

    'web.choose.title': 'Choisissez une entreprise',
    'web.choose.description':
      '{count, plural, one {Vous travaillez dans une entreprise.} other {Vous travaillez dans # entreprises.}} Vous pouvez en changer à tout moment depuis la barre du haut.',
    'web.choose.setup': 'Configuration à terminer',
    'web.none.title': 'Vous n’êtes dans aucune entreprise',
    'web.none.body':
      'Quand le propriétaire d’une entreprise vous invite, elle apparaît ici. Ou créez la vôtre.',
    'web.add': 'Ajouter une entreprise',

    'web.setup.title': 'Sécurisez d’abord votre compte',
    'web.setup.body':
      'Votre compte ouvre des entreprises et leur argent. Ajoutez une clé d’accès ou l’application d’authentification, pour qu’un mot de passe seul ne suffise jamais à entrer.',

    'web.role.owner': 'Propriétaire',
    'web.role.manager': 'Gérant',
    'web.role.accountant': 'Comptable',
    'web.role.cashier': 'Caissier',
    'web.role.storekeeper': 'Magasinier',
    'web.role.hr_officer': 'Chargé RH',
    'web.role.viewer': 'Lecteur',
    'web.role.external_accountant': 'Comptable externe',
    'web.role.other': 'Membre',

    'web.nav.home': 'Accueil',
    'web.nav.money': 'Argent',
    'web.nav.books': 'Comptabilité',
    'web.nav.sell': 'Vendre',
    'web.nav.sales': 'Ventes',
    'web.nav.purchases': 'Achats',
    'web.nav.banking': 'Banque',
    'web.nav.inventory': 'Stock',
    'web.nav.contacts': 'Contacts',
    'web.nav.accounting': 'Écritures',
    'web.nav.reports': 'Rapports',
    'web.nav.tax': 'Impôts',
    'web.nav.settings': 'Paramètres',

    'web.home.description':
      'Ce que possède cette entreprise, et où en est chaque produit.',
    'web.home.products': 'Produits',
    'web.home.until': 'Jusqu’au {date}',
    'web.standing.TRIAL': 'Essai',
    'web.standing.ACTIVE': 'Actif',
    'web.standing.OVERDUE': 'Paiement dû',
    'web.standing.READ_ONLY': 'Lecture seule',
    'web.standing.ARCHIVED': 'Archivé',

    'web.product.core': 'L’essentiel',
    'web.product.accounting': 'Comptabilité',
    'web.product.sales': 'Ventes',
    'web.product.purchases': 'Achats',
    'web.product.tax': 'Impôts',
    'web.product.banking': 'Banque',
    'web.product.inventory': 'Stock',
    'web.product.pos': 'Point de vente',
    'web.product.storefront': 'Boutique en ligne',
    'web.product.hr': 'Personnel',
    'web.product.payroll': 'Paie',
    'web.product.assets': 'Immobilisations',
    'web.product.projects': 'Projets',
    'web.product.crm': 'Relation client',
    'web.product.budgeting': 'Budgets',
    'web.product.multi_business': 'Plusieurs entreprises',

    'web.section.soon.title': 'Pas encore prêt',
    'web.section.soon.body':
      'Cette partie de HK Solutions est en construction. Elle apparaîtra ici quand elle sera prête.',
    'web.section.locked.title': 'Hors de votre formule',
    'web.section.locked.body':
      '{product} ne fait pas partie de la formule de cette entreprise. Le propriétaire peut l’ajouter.',
    'web.section.readOnly':
      'Cette entreprise peut consulter {product} mais pas le modifier tant qu’il n’est pas payé.',
  },
  ar: {},
});
