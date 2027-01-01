import { defineCatalogs } from '@hk/client/i18n';

/** The design system's own words, under "ds.". */
export const DESIGN_SYSTEM_MESSAGES = defineCatalogs({
  en: {
    'ds.shell.skipToContent': 'Skip to content',
    'ds.shell.openNavigation': 'Open the menu',
    'ds.shell.navigation': 'Main',
    'ds.nav.notInPlan': 'Not in your plan',
    'ds.sync.synced': 'Synced',
    'ds.sync.pending':
      '{count, plural, one {# change to send} other {# changes to send}}',
    'ds.sync.offline': 'Offline, saved on this device',
    'ds.sync.error': 'Sync stopped',
    'ds.switcher.button': '{name}: switch business or branch',
    'ds.switcher.add': 'Add a business',
    'ds.overlay.close': 'Close',
    'ds.menu.more': 'More actions',
    'ds.searchSelect.showOptions': 'Show options',
    'ds.searchSelect.noMatches':
      'No matches. Check the spelling, or try fewer letters.',
    'ds.auth.brand': 'HK Solutions',
    'ds.steps.done': 'done',
    'ds.checklist.met': 'met',
    'ds.checklist.unmet': 'not yet',
    'ds.phone.country': 'Country',
    'ds.phone.countryButton': 'Country: {name}, +{code}',
    'ds.phone.chooseCountry': 'Choose a country',
    'ds.phone.search': 'Search countries',
    'ds.phone.suggested': 'Suggested',
    'ds.phone.all': 'All countries',
    'ds.phone.noMatches':
      'No country matches. Try its name or its code, like 237.',
  },
  fr: {
    'ds.shell.skipToContent': 'Aller au contenu',
    'ds.shell.openNavigation': 'Ouvrir le menu',
    'ds.shell.navigation': 'Principal',
    'ds.nav.notInPlan': 'Hors de votre formule',
    'ds.sync.synced': 'Synchronisé',
    'ds.sync.pending':
      '{count, plural, one {# modification à envoyer} other {# modifications à envoyer}}',
    'ds.sync.offline': 'Hors ligne, enregistré sur cet appareil',
    'ds.sync.error': 'Synchronisation arrêtée',
    'ds.switcher.button': '{name} : changer d’entreprise ou d’agence',
    'ds.switcher.add': 'Ajouter une entreprise',
    'ds.overlay.close': 'Fermer',
    'ds.menu.more': 'Plus d’actions',
    'ds.searchSelect.showOptions': 'Afficher les options',
    'ds.searchSelect.noMatches':
      'Aucun résultat. Vérifiez l’orthographe ou tapez moins de lettres.',
    'ds.auth.brand': 'HK Solutions',
    'ds.steps.done': 'terminé',
    'ds.checklist.met': 'respectée',
    'ds.checklist.unmet': 'pas encore',
    'ds.phone.country': 'Pays',
    'ds.phone.countryButton': 'Pays : {name}, +{code}',
    'ds.phone.chooseCountry': 'Choisir un pays',
    'ds.phone.search': 'Rechercher un pays',
    'ds.phone.suggested': 'Suggestions',
    'ds.phone.all': 'Tous les pays',
    'ds.phone.noMatches':
      'Aucun pays trouvé. Essayez son nom ou son indicatif, comme 237.',
  },
  ar: {},
});
