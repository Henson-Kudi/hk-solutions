import type { Messenger } from '@hk/core/comms/application';
import type { OutgoingMessage } from '@hk/core/comms/domain';
import type { Identifier } from '@hk/core/identity/domain';
import type { Locale } from '@hk/platform/universal';
import type {
  RecoveryNotice,
  RecoveryNotices,
  SecurityAlert,
  SecurityAlerts,
} from './ports';

/**
 * The words of the messages a recovery sends to every phone number and
 * email of the person (ADR 0087, ADR 0090), per language.
 *
 * Like the code wording, these live on the server until the shared i18n
 * catalog exists (client/i18n, plan phase 4). Arabic falls back to English
 * until it is written by a speaker. The SMS wording keeps to the GSM
 * alphabet (é is in it; ç, ê and ô are not), so that it costs as few SMS
 * as it can; a test checks.
 *
 * Phones get an SMS, not WhatsApp: a WhatsApp message outside a
 * conversation needs a template approved by WhatsApp, and these are not
 * yet. Every message is marked sensitive: the start carries a link that
 * cancels, and all of them say what is happening to an account.
 */

export type RecoveryNoticeKind = 'started' | 'cancelled' | 'completed';

interface Wording {
  sms: string;
  emailSubject: string;
  emailText: string;
}

interface LanguageWording {
  started: Wording;
  cancelled: Wording;
  completed: Wording;
  /** What a completion removed, without passkeys. */
  removedPlain: string;
  /** What a completion removed, with passkeys: `{passkeys}` is their names. */
  removedWithPasskeys: string;
}

const WORDING: Record<'en' | 'fr', LanguageWording> = {
  en: {
    started: {
      sms: '{app}: someone started a recovery of your account. If it was not you, cancel it now: {link} Otherwise it can be completed after {when}.',
      emailSubject: '{app}: a recovery of your account has started',
      emailText:
        'Someone started a recovery of your {app} account, with one of its phone numbers or emails.\n\nIf it is completed, the authenticator app, the backup codes and every passkey of the account are removed, and every device is signed out. It can be completed after {when}.\n\nIf this was not you, cancel it now with this link:\n{link}\n\nIf it was you, there is nothing to do now: come back after {when} to complete it.',
    },
    cancelled: {
      sms: '{app}: the recovery of your account was cancelled. Nothing was changed.',
      emailSubject: '{app}: the recovery of your account was cancelled',
      emailText:
        'The recovery of your {app} account was cancelled. Nothing was changed: the passkeys, the authenticator app and the backup codes are as they were.\n\nIf you meant to recover your account, you can start again in 24 hours.',
    },
    completed: {
      sms: '{app}: your account was recovered and every device signed out. Removed: {removed}. If it was not you, contact {app} support now.',
      emailSubject: '{app}: your account was recovered',
      emailText:
        'Your {app} account was recovered, and every device was signed out.\n\nRemoved: {removed}.\n\nYou can sign in with your password or a code, then set up an authenticator app and passkeys again. Remove the old passkeys from the devices or password managers that held them, too.\n\nIf you did not recover your account, contact {app} support now.',
    },
    removedPlain: 'the authenticator app and the backup codes',
    removedWithPasskeys:
      'the authenticator app, the backup codes and these passkeys: {passkeys}',
  },
  fr: {
    started: {
      sms: "{app} : quelqu'un a lancé la récupération de votre compte. Si ce n'est pas vous, annulez-la maintenant : {link} Sinon, elle pourra se terminer après le {when}.",
      emailSubject: '{app} : une récupération de votre compte a commencé',
      emailText:
        "Quelqu'un a lancé la récupération de votre compte {app}, avec l'un de ses numéros ou e-mails.\n\nSi elle se termine, l'application d'authentification, les codes de secours et toutes les clés d'accès du compte sont supprimés, et tous les appareils sont déconnectés. Elle pourra se terminer après le {when}.\n\nSi ce n'est pas vous, annulez-la maintenant avec ce lien :\n{link}\n\nSi c'est vous, il n'y a rien à faire pour l'instant : revenez après le {when} pour la terminer.",
    },
    cancelled: {
      sms: "{app} : la récupération de votre compte a été annulée. Rien n'a changé.",
      emailSubject: '{app} : la récupération de votre compte a été annulée',
      emailText:
        "La récupération de votre compte {app} a été annulée. Rien n'a changé : les clés d'accès, l'application d'authentification et les codes de secours sont restés tels quels.\n\nSi vous vouliez récupérer votre compte, vous pourrez recommencer dans 24 heures.",
    },
    completed: {
      sms: "{app} : votre compte a été récupéré et tous les appareils déconnectés. Supprimés : {removed}. Si ce n'est pas vous, contactez le support {app} maintenant.",
      emailSubject: '{app} : votre compte a été récupéré',
      emailText:
        "Votre compte {app} a été récupéré, et tous les appareils ont été déconnectés.\n\nSupprimés : {removed}.\n\nVous pouvez vous connecter avec votre mot de passe ou un code, puis configurer de nouveau une application d'authentification et des clés d'accès. Supprimez aussi les anciennes clés d'accès des appareils ou gestionnaires de mots de passe qui les gardaient.\n\nSi vous n'avez pas récupéré votre compte, contactez le support {app} maintenant.",
    },
    removedPlain: "l'application d'authentification et les codes de secours",
    removedWithPasskeys:
      "l'application d'authentification, les codes de secours et ces clés d'accès : {passkeys}",
  },
};

/** The most of a passkey's name that is put in a message. */
export const RECOVERY_PASSKEY_NAME_MAX = 40;

/**
 * A passkey's name made safe to put in a message: one line, single spaces,
 * cut short. The person typed it, so it is treated as text from outside.
 */
const passkeyNameForMessage = (name: string): string => {
  const cleaned = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    Array.from(cleaned).slice(0, RECOVERY_PASSKEY_NAME_MAX).join('').trim() ||
    '?'
  );
};

/** "2026-12-14 10:00 UTC": plain, whatever the reader's language or zone. */
const whenOf = (iso: string): string =>
  `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

export interface RecoveryMessageInput {
  kind: RecoveryNoticeKind;
  identifier: Identifier;
  locale: Locale;
  /** The product's name, as the person knows it. */
  appName: string;
  /** When the recovery can be completed (ISO 8601). */
  readyAt: string;
  /** The cancel link, for a start. */
  link?: string;
  /** The names of the passkeys removed, for a completion. */
  removedPasskeys?: readonly string[];
}

/**
 * Builds the message for one phone number (an SMS) or email. Its wording
 * fills in only what is given: nothing secret but the cancel link.
 */
export const recoveryMessage = (
  input: RecoveryMessageInput,
): OutgoingMessage => {
  const language = input.locale === 'fr' ? 'fr' : 'en';
  const words = WORDING[language];
  const wording = words[input.kind];
  const passkeys = (input.removedPasskeys ?? []).map(passkeyNameForMessage);
  const values = {
    app: input.appName,
    when: whenOf(input.readyAt),
    link: input.link ?? '',
    removed:
      passkeys.length === 0
        ? words.removedPlain
        : fill(words.removedWithPasskeys, { passkeys: passkeys.join(', ') }),
  };
  const { kind, value } = input.identifier;
  return kind === 'email'
    ? {
        channel: 'email',
        to: value,
        subject: fill(wording.emailSubject, values),
        text: fill(wording.emailText, values),
        sensitive: true,
      }
    : {
        channel: 'sms',
        to: value,
        text: fill(wording.sms, values),
        sensitive: true,
      };
};

/** A notice that could not be delivered to one phone number or email. */
export interface UndeliveredRecoveryNotice {
  notice: RecoveryNoticeKind;
  recoveryId: string;
  userId: string;
  /** Which kind of identifier, never the phone number or email itself. */
  identifierKind: Identifier['kind'];
  /** The failure's code, or "UNEXPECTED" for anything else. */
  reason: string;
}

export interface MessengerRecoveryNoticesOptions {
  messenger: Messenger;
  appName: string;
  /** The address of the cancel link, built around its token. */
  cancelLink: (token: string) => string;
  /** Told of each message that did not go. It must not throw. */
  onUndelivered: (undelivered: UndeliveredRecoveryNotice) => void;
}

/**
 * Recovery notices sent through core's messenger, one message to each
 * verified phone number and email. A message that does not go is reported
 * to `onUndelivered` and the others still go: nothing here throws, as the
 * port asks.
 */
export const createMessengerRecoveryNotices = (
  options: MessengerRecoveryNoticesOptions,
): RecoveryNotices => {
  const { messenger, appName, cancelLink, onUndelivered } = options;

  const sendAll = async (
    kind: RecoveryNoticeKind,
    notice: RecoveryNotice,
    extra: Pick<RecoveryMessageInput, 'link' | 'removedPasskeys'>,
  ): Promise<void> => {
    await Promise.all(
      notice.identifiers.map(async (identifier) => {
        const report = (reason: string) =>
          onUndelivered({
            notice: kind,
            recoveryId: notice.recoveryId,
            userId: notice.userId,
            identifierKind: identifier.kind,
            reason,
          });
        try {
          const message = recoveryMessage({
            kind,
            identifier,
            locale: notice.locale,
            appName,
            readyAt: notice.readyAt,
            ...extra,
          });
          const outcome = await messenger.sendFirst([message], {
            onUnknown: 'continue',
          });
          if (!outcome.delivered) report(outcome.error.code);
        } catch {
          report('UNEXPECTED');
        }
      }),
    );
  };

  return {
    started: (notice) =>
      sendAll('started', notice, { link: cancelLink(notice.cancelToken) }),
    cancelled: (notice) => sendAll('cancelled', notice, {}),
    completed: (notice) =>
      sendAll('completed', notice, {
        removedPasskeys: notice.removedPasskeys,
      }),
  };
};

/**
 * The fixed message of every security alert's log line. An alarm matches
 * it, with the `alert: "security"` field (ADR 0090).
 */
export const SECURITY_ALERT_MESSAGE = 'security alert';

/**
 * Security alerts as warn log lines, until HK has an alerting channel (ADR
 * 0090). `warn` is the service logger's. Ids only: a phone number, an
 * email or a token never reaches an alert.
 */
export const createLogSecurityAlerts = (
  warn: (message: string, fields: Record<string, unknown>) => void,
): SecurityAlerts => ({
  raise: (alert: SecurityAlert) => {
    warn(SECURITY_ALERT_MESSAGE, { alert: 'security', ...alert });
  },
});
