import { defineCatalogs } from '@hk/client/i18n';

/**
 * The forms' own words, under "forms.". Each error says how to fix the
 * field, not only that it is wrong. A feature names its own rules in its
 * own catalog and gives the id as the schema's message (README).
 */
export const FORMS_MESSAGES = defineCatalogs({
  en: {
    'forms.error.required': 'This field is required.',
    'forms.error.tooShort':
      'Use at least {minimum, plural, one {# character} other {# characters}}.',
    'forms.error.tooLong':
      'Use at most {maximum, plural, one {# character} other {# characters}}.',
    'forms.error.exactLength':
      'Use exactly {length, plural, one {# character} other {# characters}}.',
    'forms.error.tooFew':
      'Choose at least {minimum, plural, one {# item} other {# items}}.',
    'forms.error.tooMany':
      'Choose at most {maximum, plural, one {# item} other {# items}}.',
    'forms.error.atLeast': 'Enter {minimum} or more.',
    'forms.error.moreThan': 'Enter more than {minimum}.',
    'forms.error.atMost': 'Enter {maximum} or less.',
    'forms.error.lessThan': 'Enter less than {maximum}.',
    'forms.error.number': 'Enter a number.',
    'forms.error.decimals':
      '{scale, plural, =0 {Enter a whole number, with no decimals.} one {Use at most # decimal place.} other {Use at most # decimal places.}}',
    'forms.error.email': 'Enter an email address, like name@example.com.',
    'forms.error.code': 'Enter every digit of the code.',
    'forms.error.phoneNoCountry': 'Choose the country of this number.',
    'forms.error.phoneTooShort':
      'This number is too short. Check that it has every digit.',
    'forms.error.phoneTooLong': 'This number has too many digits.',
    'forms.error.phoneInvalid':
      'This isn’t a phone number in the country chosen. Check the number and the country.',
    'forms.error.url': 'Enter a web address, like https://example.com.',
    'forms.error.format': 'Check the format of this value.',
    'forms.error.dayNotBefore': 'Choose {day} or a later day.',
    'forms.error.dayNotAfter': 'Choose {day} or an earlier day.',
    'forms.error.choice': 'Choose one of the options.',
    'forms.error.invalid': 'Check this value.',
    'forms.problem.fields':
      'Some fields need changing. Read the message under each one.',
    'forms.problem.rejected':
      'This wasn’t accepted. Check the details and try again.',
    'forms.problem.server':
      'The server couldn’t finish this. Try again in a moment.',
    'forms.problem.unexpected':
      'Something went wrong. Check your connection and try again.',
  },
  fr: {
    'forms.error.required': 'Ce champ est obligatoire.',
    'forms.error.tooShort':
      'Utilisez au moins {minimum, plural, one {# caractère} other {# caractères}}.',
    'forms.error.tooLong':
      'Utilisez au plus {maximum, plural, one {# caractère} other {# caractères}}.',
    'forms.error.exactLength':
      'Utilisez exactement {length, plural, one {# caractère} other {# caractères}}.',
    'forms.error.tooFew':
      'Choisissez au moins {minimum, plural, one {# élément} other {# éléments}}.',
    'forms.error.tooMany':
      'Choisissez au plus {maximum, plural, one {# élément} other {# éléments}}.',
    'forms.error.atLeast': 'Saisissez un nombre supérieur ou égal à {minimum}.',
    'forms.error.moreThan': 'Saisissez un nombre supérieur à {minimum}.',
    'forms.error.atMost': 'Saisissez un nombre inférieur ou égal à {maximum}.',
    'forms.error.lessThan': 'Saisissez un nombre inférieur à {maximum}.',
    'forms.error.number': 'Saisissez un nombre.',
    'forms.error.decimals':
      '{scale, plural, =0 {Saisissez un nombre entier, sans décimales.} one {Utilisez au plus # décimale.} other {Utilisez au plus # décimales.}}',
    'forms.error.email': 'Saisissez une adresse e-mail, comme nom@exemple.com.',
    'forms.error.code': 'Saisissez tous les chiffres du code.',
    'forms.error.phoneNoCountry': 'Choisissez le pays de ce numéro.',
    'forms.error.phoneTooShort':
      'Ce numéro est trop court. Vérifiez qu’il a tous ses chiffres.',
    'forms.error.phoneTooLong': 'Ce numéro a trop de chiffres.',
    'forms.error.phoneInvalid':
      'Ce n’est pas un numéro du pays choisi. Vérifiez le numéro et le pays.',
    'forms.error.url': 'Saisissez une adresse web, comme https://exemple.com.',
    'forms.error.format': 'Vérifiez le format de cette valeur.',
    'forms.error.dayNotBefore': 'Choisissez le {day} ou un jour suivant.',
    'forms.error.dayNotAfter': 'Choisissez le {day} ou un jour précédent.',
    'forms.error.choice': 'Choisissez l’une des options.',
    'forms.error.invalid': 'Vérifiez cette valeur.',
    'forms.problem.fields':
      'Certains champs sont à corriger. Lisez le message sous chacun d’eux.',
    'forms.problem.rejected':
      'Ce formulaire n’a pas été accepté. Vérifiez les informations et réessayez.',
    'forms.problem.server':
      'Le serveur n’a pas pu terminer. Réessayez dans un instant.',
    'forms.problem.unexpected':
      'Une erreur est survenue. Vérifiez votre connexion et réessayez.',
  },
  ar: {},
});
