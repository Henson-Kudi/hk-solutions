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
    'auth.identifier.phone': 'Phone',
    'auth.identifier.email': 'Email',
    'auth.identifier.phoneLabel': 'Phone number',
    'auth.identifier.emailLabel': 'Email',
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
    'auth.signUp.panelTitle':
      'Your books, your stock and your team in one place.',
    'auth.signUp.panelText':
      'Start with your number. A passkey or password comes next, then your business.',
    'auth.signUp.title': 'Create your account',
    'auth.signUp.with': 'Sign up with',
    'auth.signUp.name': 'Your name',
    'auth.signUp.nameRequired': 'Enter your name.',
    'auth.signUp.nameTooLong': 'That name is too long. Shorten it.',
    'auth.signUp.phoneHint': 'We’ll text you a 6-digit code.',
    'auth.signUp.emailHint': 'We’ll email you a 6-digit code.',
    'auth.signUp.submit': 'Send me a code',
    'auth.signUp.terms':
      'By creating an account you agree to the {terms} and the {privacy}.',
    'auth.signUp.termsLink': 'terms of use',
    'auth.signUp.privacyLink': 'privacy notice',
    'auth.signUp.have': 'Already have an account?',
    'auth.signUp.signIn': 'Sign in',
    'auth.signUp.steps': 'Signing up',
    'auth.signUp.step.details': 'Your details',
    'auth.signUp.step.verify': 'Verify',
    'auth.signUp.step.secure': 'Secure',
    'auth.signUp.step.business': 'Your business',
    'auth.signUp.verifyPanelTitle': 'Proving your number keeps it yours.',
    'auth.signUp.verifyPanelText':
      'Once it’s proved, only you can sign in with it or use it to get back in.',
    'auth.signUp.changePhone': 'Change number',
    'auth.signUp.changeEmail': 'Change email',
    'auth.signUp.verify': 'Verify',
    'auth.reset.panelTitle': 'Back in, in a minute.',
    'auth.reset.panelText':
      'A code to your phone or email, a new password, and you can sign in again.',
    'auth.reset.title': 'Reset your password',
    'auth.reset.intro':
      'We’ll send a code to the phone number or email on your account.',
    'auth.reset.with': 'Reset with',
    'auth.reset.send': 'Send me a code',
    'auth.reset.back': 'Back to sign in',
    'auth.reset.sentTitle': 'Code sent',
    'auth.reset.sent': 'It went to {destination}.',
    'auth.reset.newPassword': 'New password',
    'auth.reset.secondStep':
      'Code from your authenticator app, or a backup code',
    'auth.reset.secondStepHint':
      'Your account has an authenticator app, so a reset needs its code too.',
    'auth.reset.secondStepRequired':
      'Enter the code from your authenticator app, or a backup code.',
    'auth.reset.note':
      'Resetting signs you out on your other devices, and lifts any pause on password sign-in.',
    'auth.reset.submit': 'Reset password',
    'auth.reset.change': 'Use another number or email',
    'auth.reset.done': 'Your password is changed. Sign in with it.',
    'auth.password.rules': 'Password rules',
    'auth.password.rule.length': '{min} characters or more',
    'auth.password.rule.upper': 'A capital letter',
    'auth.password.rule.lower': 'A small letter',
    'auth.password.rule.digit': 'A number',
    'auth.password.too_short': 'That password is too short.',
    'auth.password.too_long': 'That password is too long. Use a shorter one.',
    'auth.password.no_uppercase': 'Add a capital letter.',
    'auth.password.no_lowercase': 'Add a small letter.',
    'auth.password.no_digit': 'Add a number.',
    'auth.password.too_common':
      'That’s one of the passwords people try first. Choose another.',
    'auth.password.contains_identity':
      'Don’t use your name, phone number or email in your password.',
    'problem.IDENTITY_IDENTIFIER_TAKEN':
      'An account already has this phone number or email. Sign in instead.',
    'problem.IDENTITY_IDENTIFIER_INVALID': 'Check the phone number or email.',
    'problem.IDENTITY_IDENTIFIER_REQUIRED': 'Enter a phone number or email.',
    'problem.IDENTITY_NAME_INVALID': 'Check your name.',
    'problem.IDENTITY_PASSWORD_WEAK': 'Choose a stronger password.',
    'problem.IDENTITY_SECOND_STEP_REQUIRED':
      'Enter the code from your authenticator app, or a backup code.',
    'problem.IDENTITY_ACCOUNT_LOCKED':
      'Too many wrong tries. Try again in {retryAfterSeconds, plural, one {# second} other {# seconds}}.',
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
    'auth.secure.choose': 'How do you want to secure your account?',
    'auth.secure.passkey': 'Passkey',
    'auth.secure.recommended': 'Recommended',
    'auth.secure.passkeyText':
      'Use your fingerprint, face or screen lock. Nothing to type, and nothing anyone can steal by looking.',
    'auth.secure.passkeyUnavailable':
      'This browser can’t make passkeys. Use the authenticator app, or open HK Solutions on a device that can.',
    'auth.secure.passkeyOff':
      'Passkeys aren’t available yet. Use the authenticator app.',
    'auth.secure.app': 'Authenticator app',
    'auth.secure.appText':
      'A 6-digit code from an app on your phone, such as Google Authenticator or Microsoft Authenticator.',
    'auth.secure.continue': 'Continue',
    'auth.secure.back': 'Choose another way',
    'auth.secure.passkeyHow':
      'Your device will ask for your fingerprint, face or screen lock. The passkey stays on the device; HK Solutions only keeps a public key.',
    'auth.secure.passkeyName': 'Name this passkey (optional)',
    'auth.secure.passkeyNameHint':
      'So you can tell your passkeys apart later, such as “Work laptop”.',
    'auth.secure.passkeyAdd': 'Add a passkey',
    'auth.secure.passkeyClosed':
      'The passkey prompt was closed. Add it when you’re ready.',
    'auth.secure.passkeyExists':
      'This device already has a passkey for your account. Use another device, or the authenticator app.',
    'auth.secure.passkeyAdded': 'Passkey “{name}” added',
    'auth.secure.passkeyAddedText':
      'Next time, sign in with it: no password needed.',
    'auth.secure.appSteps': 'Setting up the authenticator app',
    'auth.secure.step.scan': 'Scan',
    'auth.secure.step.check': 'Enter a code',
    'auth.secure.step.save': 'Save backup codes',
    'auth.secure.scanText':
      'Open your authenticator app, add an account, and scan this code. If you can’t scan, type the key instead.',
    'auth.secure.qrLabel': 'QR code to scan with your authenticator app',
    'auth.secure.keyLabel': 'Key',
    'auth.secure.copyKey': 'Copy the key',
    'auth.secure.scanned': 'I’ve added it',
    'auth.secure.appCode': 'Code from your authenticator app',
    'auth.secure.codeRequired': 'Enter the 6 digits the app shows.',
    'auth.secure.codeWrong':
      'That code isn’t right. Check the time on your phone, and try the next one.',
    'auth.secure.codeWrongLeft':
      '{left, plural, =0 {That code isn’t right, and no tries are left.} one {That code isn’t right. # try left.} other {That code isn’t right. # tries left.}}',
    'auth.secure.setupExpired':
      'That set-up has run out. Start again to get a new code to scan.',
    'auth.secure.turnOn': 'Turn on',
    'auth.secure.showQrAgain': 'Show the QR code again',
    'auth.secure.appOn': 'The authenticator app is on',
    'auth.secure.codesText':
      'If you lose your phone, each of these codes signs you in once. Keep them somewhere safe, away from your phone. You won’t see them again.',
    'auth.secure.codesLabel': 'Backup codes',
    'auth.secure.codesFile': 'HK Solutions backup codes. Each one works once.',
    'auth.secure.copyCodes': 'Copy the codes',
    'auth.secure.downloadCodes': 'Download',
    'auth.secure.saved': 'I have saved my backup codes',
    'problem.IDENTITY_PASSKEYS_OFF':
      'Passkeys aren’t available yet. Use the authenticator app.',
    'problem.IDENTITY_PASSKEY_LIMIT':
      'You have as many passkeys as allowed. Remove one in your settings first.',
    'problem.IDENTITY_PASSKEY_ALREADY_REGISTERED':
      'That passkey is already added.',
    'problem.IDENTITY_AUTHENTICATOR_CODE_INVALID': 'That code isn’t right.',
    'auth.stepUp.title': 'Confirm it’s you',
    'auth.stepUp.codeSentTo': 'We sent a code to {destination}.',
    'auth.stepUp.password': 'Password',
    'auth.stepUp.sentCode': 'Code we sent',
    'auth.stepUp.appCode': 'Code from your authenticator app',
    'auth.stepUp.backupCode': 'Backup code',
    'auth.stepUp.useBackup': 'Use a backup code instead',
    'auth.stepUp.useApp': 'Use the authenticator app instead',
    'auth.stepUp.usePasskey': 'Confirm with a passkey',
    'auth.stepUp.passkeyClosed':
      'The passkey prompt was closed. Try again when you’re ready.',
    'auth.stepUp.required': 'Fill in each box to confirm.',
    'auth.stepUp.wrong': 'That isn’t right. Check it and try again.',
    'auth.stepUp.wrongLeft':
      '{left, plural, =0 {That isn’t right, and no tries are left.} one {That isn’t right. # try left.} other {That isn’t right. # tries left.}}',
    'auth.stepUp.confirm': 'Confirm',
    'auth.stepUp.cancel': 'Cancel',
    'problem.IDENTITY_STEP_UP_EXPIRED':
      'This confirmation is no longer open. Close it and try again.',
    'problem.IDENTITY_STEP_UP_LOCKED':
      'Too many wrong answers. Wait a few minutes, then try again.',
    'problem.IDENTITY_STEP_UP_PROOF_INVALID':
      'That isn’t right. Check it and try again.',
    'problem.STEP_UP_REQUIRED': 'Confirm it’s you to do this.',
    'problem.STEP_UP_INVALID': 'That confirmation has run out. Try again.',
  },
  fr: {
    'auth.panel.title': 'Bon retour.',
    'auth.panel.text':
      'Une seule connexion pour toutes les entreprises où vous travaillez : que vous en soyez le propriétaire, que vous teniez une caisse ou la comptabilité.',
    'auth.panel.offline':
      'Hors ligne ? La connexion demande Internet. Une fois connecté, les ventes et le stock continuent de fonctionner sans.',
    'auth.signIn.title': 'Connexion',
    'auth.signIn.with': 'Se connecter avec',
    'auth.identifier.phone': 'Téléphone',
    'auth.identifier.email': 'E-mail',
    'auth.identifier.phoneLabel': 'Numéro de téléphone',
    'auth.identifier.emailLabel': 'E-mail',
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
    'auth.signUp.panelTitle':
      'Vos comptes, votre stock et votre équipe au même endroit.',
    'auth.signUp.panelText':
      'Commencez par votre numéro. Une clé d’accès ou un mot de passe vient ensuite, puis votre entreprise.',
    'auth.signUp.title': 'Créer votre compte',
    'auth.signUp.with': 'S’inscrire avec',
    'auth.signUp.name': 'Votre nom',
    'auth.signUp.nameRequired': 'Saisissez votre nom.',
    'auth.signUp.nameTooLong': 'Ce nom est trop long. Raccourcissez-le.',
    'auth.signUp.phoneHint':
      'Nous vous enverrons un code à 6 chiffres par SMS.',
    'auth.signUp.emailHint':
      'Nous vous enverrons un code à 6 chiffres par e-mail.',
    'auth.signUp.submit': 'Recevoir un code',
    'auth.signUp.terms':
      'En créant un compte, vous acceptez les {terms} et la {privacy}.',
    'auth.signUp.termsLink': 'conditions d’utilisation',
    'auth.signUp.privacyLink': 'politique de confidentialité',
    'auth.signUp.have': 'Vous avez déjà un compte ?',
    'auth.signUp.signIn': 'Se connecter',
    'auth.signUp.steps': 'Inscription',
    'auth.signUp.step.details': 'Vous',
    'auth.signUp.step.verify': 'Vérification',
    'auth.signUp.step.secure': 'Sécurité',
    'auth.signUp.step.business': 'Entreprise',
    'auth.signUp.verifyPanelTitle':
      'Prouver votre numéro, c’est le garder à vous.',
    'auth.signUp.verifyPanelText':
      'Une fois prouvé, vous seul pouvez vous connecter avec lui ou l’utiliser pour retrouver l’accès.',
    'auth.signUp.changePhone': 'Changer de numéro',
    'auth.signUp.changeEmail': 'Changer d’e-mail',
    'auth.signUp.verify': 'Vérifier',
    'auth.reset.panelTitle': 'De retour en une minute.',
    'auth.reset.panelText':
      'Un code sur votre téléphone ou par e-mail, un nouveau mot de passe, et vous pouvez vous reconnecter.',
    'auth.reset.title': 'Réinitialiser le mot de passe',
    'auth.reset.intro':
      'Nous enverrons un code au numéro ou à l’e-mail de votre compte.',
    'auth.reset.with': 'Réinitialiser avec',
    'auth.reset.send': 'Recevoir un code',
    'auth.reset.back': 'Retour à la connexion',
    'auth.reset.sentTitle': 'Code envoyé',
    'auth.reset.sent': 'Il a été envoyé au {destination}.',
    'auth.reset.newPassword': 'Nouveau mot de passe',
    'auth.reset.secondStep':
      'Code de votre application d’authentification, ou code de secours',
    'auth.reset.secondStepHint':
      'Votre compte a une application d’authentification : une réinitialisation demande aussi son code.',
    'auth.reset.secondStepRequired':
      'Saisissez le code de votre application d’authentification, ou un code de secours.',
    'auth.reset.note':
      'La réinitialisation vous déconnecte de vos autres appareils et lève toute suspension de la connexion par mot de passe.',
    'auth.reset.submit': 'Réinitialiser le mot de passe',
    'auth.reset.change': 'Utiliser un autre numéro ou e-mail',
    'auth.reset.done': 'Votre mot de passe est changé. Connectez-vous avec.',
    'auth.password.rules': 'Règles du mot de passe',
    'auth.password.rule.length': '{min} caractères ou plus',
    'auth.password.rule.upper': 'Une majuscule',
    'auth.password.rule.lower': 'Une minuscule',
    'auth.password.rule.digit': 'Un chiffre',
    'auth.password.too_short': 'Ce mot de passe est trop court.',
    'auth.password.too_long':
      'Ce mot de passe est trop long. Choisissez-en un plus court.',
    'auth.password.no_uppercase': 'Ajoutez une majuscule.',
    'auth.password.no_lowercase': 'Ajoutez une minuscule.',
    'auth.password.no_digit': 'Ajoutez un chiffre.',
    'auth.password.too_common':
      'C’est l’un des mots de passe que l’on essaie en premier. Choisissez-en un autre.',
    'auth.password.contains_identity':
      'N’utilisez pas votre nom, votre numéro ou votre e-mail dans le mot de passe.',
    'problem.IDENTITY_IDENTIFIER_TAKEN':
      'Un compte a déjà ce numéro ou cet e-mail. Connectez-vous plutôt.',
    'problem.IDENTITY_IDENTIFIER_INVALID': 'Vérifiez le numéro ou l’e-mail.',
    'problem.IDENTITY_IDENTIFIER_REQUIRED': 'Saisissez un numéro ou un e-mail.',
    'problem.IDENTITY_NAME_INVALID': 'Vérifiez votre nom.',
    'problem.IDENTITY_PASSWORD_WEAK': 'Choisissez un mot de passe plus solide.',
    'problem.IDENTITY_SECOND_STEP_REQUIRED':
      'Saisissez le code de votre application d’authentification, ou un code de secours.',
    'problem.IDENTITY_ACCOUNT_LOCKED':
      'Trop d’essais erronés. Réessayez dans {retryAfterSeconds, plural, one {# seconde} other {# secondes}}.',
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
    'auth.secure.choose': 'Comment voulez-vous protéger votre compte ?',
    'auth.secure.passkey': 'Clé d’accès',
    'auth.secure.recommended': 'Conseillé',
    'auth.secure.passkeyText':
      'Utilisez votre empreinte, votre visage ou le verrouillage de l’écran. Rien à taper, et rien à voler en regardant.',
    'auth.secure.passkeyUnavailable':
      'Ce navigateur ne peut pas créer de clé d’accès. Utilisez l’application d’authentification, ou ouvrez HK Solutions sur un appareil qui le peut.',
    'auth.secure.passkeyOff':
      'Les clés d’accès ne sont pas encore disponibles. Utilisez l’application d’authentification.',
    'auth.secure.app': 'Application d’authentification',
    'auth.secure.appText':
      'Un code à 6 chiffres d’une application sur votre téléphone, comme Google Authenticator ou Microsoft Authenticator.',
    'auth.secure.continue': 'Continuer',
    'auth.secure.back': 'Choisir une autre méthode',
    'auth.secure.passkeyHow':
      'Votre appareil demandera votre empreinte, votre visage ou le verrouillage de l’écran. La clé reste sur l’appareil ; HK Solutions ne garde qu’une clé publique.',
    'auth.secure.passkeyName': 'Nommer cette clé (facultatif)',
    'auth.secure.passkeyNameHint':
      'Pour distinguer vos clés plus tard, par exemple « Portable du bureau ».',
    'auth.secure.passkeyAdd': 'Ajouter une clé d’accès',
    'auth.secure.passkeyClosed':
      'La fenêtre de la clé d’accès a été fermée. Ajoutez-la quand vous êtes prêt.',
    'auth.secure.passkeyExists':
      'Cet appareil a déjà une clé d’accès pour votre compte. Utilisez un autre appareil, ou l’application d’authentification.',
    'auth.secure.passkeyAdded': 'Clé d’accès « {name} » ajoutée',
    'auth.secure.passkeyAddedText':
      'La prochaine fois, connectez-vous avec elle : pas besoin de mot de passe.',
    'auth.secure.appSteps': 'Configuration de l’application d’authentification',
    'auth.secure.step.scan': 'Scanner',
    'auth.secure.step.check': 'Saisir un code',
    'auth.secure.step.save': 'Garder les codes de secours',
    'auth.secure.scanText':
      'Ouvrez votre application d’authentification, ajoutez un compte et scannez ce code. Si vous ne pouvez pas scanner, tapez la clé.',
    'auth.secure.qrLabel':
      'Code QR à scanner avec votre application d’authentification',
    'auth.secure.keyLabel': 'Clé',
    'auth.secure.copyKey': 'Copier la clé',
    'auth.secure.scanned': 'Je l’ai ajouté',
    'auth.secure.appCode': 'Code de votre application d’authentification',
    'auth.secure.codeRequired': 'Saisissez les 6 chiffres de l’application.',
    'auth.secure.codeWrong':
      'Ce code n’est pas le bon. Vérifiez l’heure de votre téléphone, et essayez le suivant.',
    'auth.secure.codeWrongLeft':
      '{left, plural, =0 {Ce code n’est pas le bon, et il ne reste plus d’essai.} one {Ce code n’est pas le bon. Il reste # essai.} other {Ce code n’est pas le bon. Il reste # essais.}}',
    'auth.secure.setupExpired':
      'Cette configuration a expiré. Recommencez pour obtenir un nouveau code à scanner.',
    'auth.secure.turnOn': 'Activer',
    'auth.secure.showQrAgain': 'Afficher à nouveau le code QR',
    'auth.secure.appOn': 'L’application d’authentification est activée',
    'auth.secure.codesText':
      'Si vous perdez votre téléphone, chacun de ces codes vous connecte une fois. Gardez-les en lieu sûr, loin de votre téléphone. Vous ne les reverrez pas.',
    'auth.secure.codesLabel': 'Codes de secours',
    'auth.secure.codesFile':
      'Codes de secours HK Solutions. Chacun ne sert qu’une fois.',
    'auth.secure.copyCodes': 'Copier les codes',
    'auth.secure.downloadCodes': 'Télécharger',
    'auth.secure.saved': 'J’ai enregistré mes codes de secours',
    'problem.IDENTITY_PASSKEYS_OFF':
      'Les clés d’accès ne sont pas encore disponibles. Utilisez l’application d’authentification.',
    'problem.IDENTITY_PASSKEY_LIMIT':
      'Vous avez le nombre maximal de clés d’accès. Retirez-en une dans vos paramètres d’abord.',
    'problem.IDENTITY_PASSKEY_ALREADY_REGISTERED':
      'Cette clé d’accès est déjà ajoutée.',
    'problem.IDENTITY_AUTHENTICATOR_CODE_INVALID': 'Ce code n’est pas le bon.',
    'auth.stepUp.title': 'Confirmez que c’est vous',
    'auth.stepUp.codeSentTo': 'Nous avons envoyé un code au {destination}.',
    'auth.stepUp.password': 'Mot de passe',
    'auth.stepUp.sentCode': 'Code reçu',
    'auth.stepUp.appCode': 'Code de votre application d’authentification',
    'auth.stepUp.backupCode': 'Code de secours',
    'auth.stepUp.useBackup': 'Utiliser plutôt un code de secours',
    'auth.stepUp.useApp': 'Utiliser plutôt l’application d’authentification',
    'auth.stepUp.usePasskey': 'Confirmer avec une clé d’accès',
    'auth.stepUp.passkeyClosed':
      'La fenêtre de la clé d’accès a été fermée. Réessayez quand vous êtes prêt.',
    'auth.stepUp.required': 'Remplissez chaque case pour confirmer.',
    'auth.stepUp.wrong': 'Ce n’est pas ça. Vérifiez et réessayez.',
    'auth.stepUp.wrongLeft':
      '{left, plural, =0 {Ce n’est pas ça, et il ne reste plus d’essai.} one {Ce n’est pas ça. Il reste # essai.} other {Ce n’est pas ça. Il reste # essais.}}',
    'auth.stepUp.confirm': 'Confirmer',
    'auth.stepUp.cancel': 'Annuler',
    'problem.IDENTITY_STEP_UP_EXPIRED':
      'Cette confirmation n’est plus ouverte. Fermez-la et réessayez.',
    'problem.IDENTITY_STEP_UP_LOCKED':
      'Trop de mauvaises réponses. Attendez quelques minutes, puis réessayez.',
    'problem.IDENTITY_STEP_UP_PROOF_INVALID':
      'Ce n’est pas ça. Vérifiez et réessayez.',
    'problem.STEP_UP_REQUIRED': 'Confirmez que c’est vous pour faire ceci.',
    'problem.STEP_UP_INVALID': 'Cette confirmation a expiré. Réessayez.',
  },
  ar: {},
});
