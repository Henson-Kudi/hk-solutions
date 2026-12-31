import { defineCatalogs } from '../lib/catalogs';

/**
 * Words every screen shares. A feature's own words live in its lib, under
 * its own prefix ("sales.", "onboarding."). Arabic waits for the UAE
 * compliance work and a translator (ADR 0129); until then it shows English.
 */
export const COMMON_MESSAGES = defineCatalogs({
  en: {
    'common.cancel': 'Cancel',
    'common.close': 'Close',
    'common.back': 'Back',
    'common.continue': 'Continue',
    'common.saveChanges': 'Save changes',
    'common.tryAgain': 'Try again',
    'common.loading': 'Loading…',
    'common.selected': '{count, plural, one {# selected} other {# selected}}',
  },
  fr: {
    'common.cancel': 'Annuler',
    'common.close': 'Fermer',
    'common.back': 'Retour',
    'common.continue': 'Continuer',
    'common.saveChanges': 'Enregistrer les modifications',
    'common.tryAgain': 'Réessayer',
    'common.loading': 'Chargement…',
    'common.selected':
      '{count, plural, one {# sélectionné} other {# sélectionnés}}',
  },
  ar: {},
});
