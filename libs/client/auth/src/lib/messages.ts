import { defineCatalogs } from '@hk/client/i18n';

/**
 * The sign-in screens' words, under "auth.", and core's refusals under
 * "problem.<code>", which the forms lib shows above a form (ADR 0130).
 * Arabic comes later, with the other catalogs.
 */
export const AUTH_MESSAGES = defineCatalogs({
  en: {
    'auth.panel.title': 'Welcome back.',
    'auth.panel.text':
      'One sign-in for every business you work in, whether you own it, run a till there or keep its books.',
    'auth.panel.offline':
      'Working offline? Signing in needs a connection. Once you’re in, sales and stock keep working without one.',
    'auth.signIn.title': 'Sign in',
    'auth.signIn.with': 'Sign in with',
    'auth.signIn.phone': 'Phone',
    'auth.signIn.email': 'Email',
    'auth.signIn.phoneLabel': 'Phone number',
    'auth.signIn.emailLabel': 'Email',
    'auth.signIn.password': 'Password',
    'auth.signIn.forgot': 'Forgot it?',
    'auth.signIn.submit': 'Sign in',
    'auth.signIn.sendCode': 'Send me a code instead',
    'auth.signIn.passkey': 'Sign in with a passkey',
    'auth.signIn.or': 'or',
    'auth.signIn.new': 'New to HK Solutions?',
    'auth.signIn.create': 'Create an account',
    'auth.signIn.passwordRequired': 'Enter your password.',
    'auth.locked.title':
      'Password sign-in is paused for {minutes, plural, one {# minute} other {# minutes}}',
    'auth.locked.text':
      'There were too many wrong passwords in a row. You can still sign in with a code or a passkey, or reset your password.',
    'auth.passkeysOff':
      'Passkeys aren’t available here. Sign in with your password or a code.',
    'auth.unreachable':
      'HK Solutions can’t be reached. Check your connection and try again.',
    'auth.code.title': 'Enter the code',
    'auth.code.sentSms': 'We sent a 6-digit code by SMS to {destination}.',
    'auth.code.sentWhatsapp':
      'We sent a 6-digit code on WhatsApp to {destination}.',
    'auth.code.sentEmail': 'We sent a 6-digit code to {destination}.',
    'auth.code.label': 'Code',
    'auth.code.hint': 'It works for 10 minutes.',
    'auth.code.submit': 'Continue',
    'auth.code.resend': 'Send a new code',
    'auth.code.resent': 'A new code is on its way.',
    'auth.code.wait':
      'You can ask for a new code in {seconds, plural, one {# second} other {# seconds}}.',
    'auth.code.back': 'Use another number or email',
    'auth.code.wrong':
      'That code isn’t right. {attemptsLeft, plural, one {# try left} other {# tries left}}.',
    'auth.code.required': 'Enter the 6 digits of the code.',
    'auth.second.title': 'Confirm it’s you',
    'auth.second.authenticator':
      'Open your authenticator app and enter the 6-digit code it shows for HK Solutions.',
    'auth.second.backup':
      'Enter one of the backup codes you saved when you set up the app. Each one works once.',
    'auth.second.authenticatorLabel': 'Code from the app',
    'auth.second.backupLabel': 'Backup code',
    'auth.second.useBackup': 'Use a backup code instead',
    'auth.second.useApp': 'Use the authenticator app instead',
    'auth.second.submit': 'Sign in',
    'auth.second.back': 'Start again',
    'auth.second.required': 'Enter the code.',
    'problem.IDENTITY_CREDENTIALS_INVALID':
      'That phone number or email and password don’t match.',
    'problem.IDENTITY_OTP_INVALID': 'That code isn’t right.',
    'problem.IDENTITY_OTP_EXPIRED':
      'That code has stopped working. Ask for a new one.',
    'problem.IDENTITY_OTP_MAX_ATTEMPTS':
      'Too many wrong codes. Ask for a new one.',
    'problem.IDENTITY_OTP_RESEND_TOO_SOON':
      'A code was sent a moment ago. Wait {retryAfterSeconds, plural, one {# second} other {# seconds}} before asking again.',
    'problem.IDENTITY_OTP_RESEND_LIMIT':
      'Too many codes were asked for. Try again in {retryAfterSeconds, plural, one {# second} other {# seconds}}.',
    'problem.IDENTITY_OTP_DELIVERY_FAILED':
      'The code couldn’t be sent. Check the number or email, or try again later.',
    'problem.IDENTITY_ACCOUNT_UNAVAILABLE':
      'This account can’t sign in. Contact HK Solutions support.',
    'problem.IDENTITY_PASSKEY_INVALID':
      'That passkey isn’t one we know. Sign in another way, then add it in your settings.',
    'problem.IDENTITY_SECOND_STEP_INVALID': 'That code isn’t right.',
    'problem.IDENTITY_SECOND_STEP_EXPIRED':
      'That took too long. Sign in again.',
  },
  fr: {
    'auth.panel.title': 'Bon retour.',
    'auth.panel.text':
      'Une seule connexion pour toutes les entreprises où vous travaillez : que vous en soyez le propriétaire, que vous teniez une caisse ou la comptabilité.',
    'auth.panel.offline':
      'Hors ligne ? La connexion demande Internet. Une fois connecté, les ventes et le stock continuent de fonctionner sans.',
    'auth.signIn.title': 'Connexion',
    'auth.signIn.with': 'Se connecter avec',
    'auth.signIn.phone': 'Téléphone',
    'auth.signIn.email': 'E-mail',
    'auth.signIn.phoneLabel': 'Numéro de téléphone',
    'auth.signIn.emailLabel': 'E-mail',
    'auth.signIn.password': 'Mot de passe',
    'auth.signIn.forgot': 'Oublié ?',
    'auth.signIn.submit': 'Se connecter',
    'auth.signIn.sendCode': 'M’envoyer plutôt un code',
    'auth.signIn.passkey': 'Se connecter avec une clé d’accès',
    'auth.signIn.or': 'ou',
    'auth.signIn.new': 'Nouveau sur HK Solutions ?',
    'auth.signIn.create': 'Créer un compte',
    'auth.signIn.passwordRequired': 'Saisissez votre mot de passe.',
    'auth.locked.title':
      'La connexion par mot de passe est suspendue pendant {minutes, plural, one {# minute} other {# minutes}}',
    'auth.locked.text':
      'Trop de mots de passe erronés d’affilée. Vous pouvez toujours vous connecter avec un code ou une clé d’accès, ou réinitialiser votre mot de passe.',
    'auth.passkeysOff':
      'Les clés d’accès ne sont pas disponibles ici. Connectez-vous avec votre mot de passe ou un code.',
    'auth.unreachable':
      'HK Solutions est injoignable. Vérifiez votre connexion et réessayez.',
    'auth.code.title': 'Saisissez le code',
    'auth.code.sentSms':
      'Nous avons envoyé un code à 6 chiffres par SMS au {destination}.',
    'auth.code.sentWhatsapp':
      'Nous avons envoyé un code à 6 chiffres sur WhatsApp au {destination}.',
    'auth.code.sentEmail':
      'Nous avons envoyé un code à 6 chiffres à {destination}.',
    'auth.code.label': 'Code',
    'auth.code.hint': 'Il est valable 10 minutes.',
    'auth.code.submit': 'Continuer',
    'auth.code.resend': 'Envoyer un nouveau code',
    'auth.code.resent': 'Un nouveau code est en route.',
    'auth.code.wait':
      'Vous pourrez demander un nouveau code dans {seconds, plural, one {# seconde} other {# secondes}}.',
    'auth.code.back': 'Utiliser un autre numéro ou e-mail',
    'auth.code.wrong':
      'Ce code n’est pas le bon. {attemptsLeft, plural, one {Encore # essai} other {Encore # essais}}.',
    'auth.code.required': 'Saisissez les 6 chiffres du code.',
    'auth.second.title': 'Confirmez que c’est vous',
    'auth.second.authenticator':
      'Ouvrez votre application d’authentification et saisissez le code à 6 chiffres affiché pour HK Solutions.',
    'auth.second.backup':
      'Saisissez l’un des codes de secours enregistrés lors de la configuration de l’application. Chacun ne sert qu’une fois.',
    'auth.second.authenticatorLabel': 'Code de l’application',
    'auth.second.backupLabel': 'Code de secours',
    'auth.second.useBackup': 'Utiliser plutôt un code de secours',
    'auth.second.useApp': 'Utiliser plutôt l’application d’authentification',
    'auth.second.submit': 'Se connecter',
    'auth.second.back': 'Recommencer',
    'auth.second.required': 'Saisissez le code.',
    'problem.IDENTITY_CREDENTIALS_INVALID':
      'Ce numéro de téléphone ou cet e-mail et ce mot de passe ne correspondent pas.',
    'problem.IDENTITY_OTP_INVALID': 'Ce code n’est pas le bon.',
    'problem.IDENTITY_OTP_EXPIRED':
      'Ce code ne fonctionne plus. Demandez-en un nouveau.',
    'problem.IDENTITY_OTP_MAX_ATTEMPTS':
      'Trop de codes erronés. Demandez-en un nouveau.',
    'problem.IDENTITY_OTP_RESEND_TOO_SOON':
      'Un code vient d’être envoyé. Attendez {retryAfterSeconds, plural, one {# seconde} other {# secondes}} avant d’en redemander un.',
    'problem.IDENTITY_OTP_RESEND_LIMIT':
      'Trop de codes ont été demandés. Réessayez dans {retryAfterSeconds, plural, one {# seconde} other {# secondes}}.',
    'problem.IDENTITY_OTP_DELIVERY_FAILED':
      'Le code n’a pas pu être envoyé. Vérifiez le numéro ou l’e-mail, ou réessayez plus tard.',
    'problem.IDENTITY_ACCOUNT_UNAVAILABLE':
      'Ce compte ne peut pas se connecter. Contactez le support HK Solutions.',
    'problem.IDENTITY_PASSKEY_INVALID':
      'Cette clé d’accès nous est inconnue. Connectez-vous autrement, puis ajoutez-la dans vos paramètres.',
    'problem.IDENTITY_SECOND_STEP_INVALID': 'Ce code n’est pas le bon.',
    'problem.IDENTITY_SECOND_STEP_EXPIRED':
      'C’était trop long. Connectez-vous à nouveau.',
  },
  ar: {},
});
