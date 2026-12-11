import type { Messenger } from '@hk/core/comms/application';
import type { OutgoingMessage } from '@hk/core/comms/domain';
import {
  maskIdentifier,
  type Identifier,
  type IdentifierKind,
} from '@hk/core/identity/domain';
import type { Locale } from '@hk/platform/universal';
import type { IdentifierChangeNotices } from './ports';

/**
 * The words of the messages a change of phone number or email sends (ADR
 * 0087, ADR 0092), per language, per kind and per event.
 *
 * As the recovery notices: on the server until the shared i18n catalog
 * exists (plan phase 4); Arabic falls back to English; SMS wording keeps to
 * the GSM alphabet (é, è and à are in it; ç, ê and ô are not), which a test
 * checks; phones get an SMS, not WhatsApp, until templates are approved;
 * every message is sensitive. The new phone number or email is shown
 * masked: the person recognises it, a stranger reading over a shoulder
 * does not learn it.
 */

export type IdentifierChangeNoticeKind = 'changed' | 'added' | 'cancelled';

interface Wording {
  sms: string;
  emailSubject: string;
  emailText: string;
}

type ByKind = Record<IdentifierKind, Wording>;

const WORDING: Record<
  'en' | 'fr',
  Record<IdentifierChangeNoticeKind, ByKind>
> = {
  en: {
    changed: {
      phone: {
        sms: '{app}: the phone number of your account was changed to {new}. If it was not you, cancel it now: {link} The link works until {when}.',
        emailSubject: '{app}: the phone number of your account was changed',
        emailText:
          'The phone number of your {app} account was changed to {new}.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, someone may be taking over your account. Cancel the change now with this link: the old phone number comes back and every device is signed out.\n{link}\n\nThe link works until {when}.',
      },
      email: {
        sms: '{app}: the email of your account was changed to {new}. If it was not you, cancel it now: {link} The link works until {when}.',
        emailSubject: '{app}: the email of your account was changed',
        emailText:
          'The email of your {app} account was changed to {new}.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, someone may be taking over your account. Cancel the change now with this link: the old email comes back and every device is signed out.\n{link}\n\nThe link works until {when}.',
      },
    },
    added: {
      phone: {
        sms: '{app}: the phone number {new} was added to your account. If it was not you, cancel it now: {link} The link works until {when}.',
        emailSubject: '{app}: a phone number was added to your account',
        emailText:
          'The phone number {new} was added to your {app} account.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, someone may be taking over your account. Cancel it now with this link: the phone number is removed and every device is signed out.\n{link}\n\nThe link works until {when}.',
      },
      email: {
        sms: '{app}: the email {new} was added to your account. If it was not you, cancel it now: {link} The link works until {when}.',
        emailSubject: '{app}: an email was added to your account',
        emailText:
          'The email {new} was added to your {app} account.\n\nIf this was you, there is nothing to do.\n\nIf it was not you, someone may be taking over your account. Cancel it now with this link: the email is removed and every device is signed out.\n{link}\n\nThe link works until {when}.',
      },
    },
    cancelled: {
      phone: {
        sms: '{app}: the change of phone number on your account was cancelled, and every device signed out. Sign in again, then change your password.',
        emailSubject: '{app}: the change of phone number was cancelled',
        emailText:
          'The change of phone number on your {app} account was cancelled, and every device was signed out.\n\nSign in again, then change your password: whoever made the change may know it.',
      },
      email: {
        sms: '{app}: the change of email on your account was cancelled, and every device signed out. Sign in again, then change your password.',
        emailSubject: '{app}: the change of email was cancelled',
        emailText:
          'The change of email on your {app} account was cancelled, and every device was signed out.\n\nSign in again, then change your password: whoever made the change may know it.',
      },
    },
  },
  fr: {
    changed: {
      phone: {
        sms: "{app} : le numéro de téléphone de votre compte a été remplacé par {new}. Si ce n'est pas vous, annulez maintenant : {link} Le lien marche jusqu'au {when}.",
        emailSubject:
          '{app} : le numéro de téléphone de votre compte a été remplacé',
        emailText:
          "Le numéro de téléphone de votre compte {app} a été remplacé par {new}.\n\nSi c'est vous, il n'y a rien à faire.\n\nSi ce n'est pas vous, quelqu'un essaie peut-être de prendre votre compte. Annulez la modification maintenant avec ce lien : l'ancien numéro revient et tous les appareils sont déconnectés.\n{link}\n\nLe lien fonctionne jusqu'au {when}.",
      },
      email: {
        sms: "{app} : l'adresse e-mail de votre compte a été remplacée par {new}. Si ce n'est pas vous, annulez maintenant : {link} Le lien marche jusqu'au {when}.",
        emailSubject:
          "{app} : l'adresse e-mail de votre compte a été remplacée",
        emailText:
          "L'adresse e-mail de votre compte {app} a été remplacée par {new}.\n\nSi c'est vous, il n'y a rien à faire.\n\nSi ce n'est pas vous, quelqu'un essaie peut-être de prendre votre compte. Annulez la modification maintenant avec ce lien : l'ancienne adresse revient et tous les appareils sont déconnectés.\n{link}\n\nLe lien fonctionne jusqu'au {when}.",
      },
    },
    added: {
      phone: {
        sms: "{app} : le numéro {new} a été ajouté à votre compte. Si ce n'est pas vous, annulez maintenant : {link} Le lien marche jusqu'au {when}.",
        emailSubject:
          '{app} : un numéro de téléphone a été ajouté à votre compte',
        emailText:
          "Le numéro de téléphone {new} a été ajouté à votre compte {app}.\n\nSi c'est vous, il n'y a rien à faire.\n\nSi ce n'est pas vous, quelqu'un essaie peut-être de prendre votre compte. Annulez maintenant avec ce lien : le numéro est retiré et tous les appareils sont déconnectés.\n{link}\n\nLe lien fonctionne jusqu'au {when}.",
      },
      email: {
        sms: "{app} : l'adresse e-mail {new} a été ajoutée à votre compte. Si ce n'est pas vous, annulez maintenant : {link} Le lien marche jusqu'au {when}.",
        emailSubject: '{app} : une adresse e-mail a été ajoutée à votre compte',
        emailText:
          "L'adresse e-mail {new} a été ajoutée à votre compte {app}.\n\nSi c'est vous, il n'y a rien à faire.\n\nSi ce n'est pas vous, quelqu'un essaie peut-être de prendre votre compte. Annulez maintenant avec ce lien : l'adresse est retirée et tous les appareils sont déconnectés.\n{link}\n\nLe lien fonctionne jusqu'au {when}.",
      },
    },
    cancelled: {
      phone: {
        sms: '{app} : la modification du numéro de téléphone de votre compte a été annulée et tous les appareils déconnectés. Reconnectez-vous, puis changez votre mot de passe.',
        emailSubject:
          '{app} : la modification du numéro de téléphone a été annulée',
        emailText:
          'La modification du numéro de téléphone de votre compte {app} a été annulée, et tous les appareils ont été déconnectés.\n\nReconnectez-vous, puis changez votre mot de passe : la personne qui a fait la modification le connaît peut-être.',
      },
      email: {
        sms: "{app} : la modification de l'adresse e-mail de votre compte a été annulée et tous les appareils déconnectés. Reconnectez-vous, puis changez votre mot de passe.",
        emailSubject:
          "{app} : la modification de l'adresse e-mail a été annulée",
        emailText:
          "La modification de l'adresse e-mail de votre compte {app} a été annulée, et tous les appareils ont été déconnectés.\n\nReconnectez-vous, puis changez votre mot de passe : la personne qui a fait la modification le connaît peut-être.",
      },
    },
  },
};

/** "2026-12-19 10:00 UTC": plain, whatever the reader's language or zone. */
const whenOf = (iso: string): string =>
  `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

export interface IdentifierChangeMessageInput {
  event: IdentifierChangeNoticeKind;
  /** Where the message goes. */
  to: Identifier;
  /** The phone number or email put in place: shown masked. */
  newIdentifier: Identifier;
  locale: Locale;
  appName: string;
  /** Until when the link works (ISO 8601). */
  settlesAt: string;
  /** The cancel link, for a change or an addition. */
  link?: string;
}

/** Builds the message for one phone number (an SMS) or email. */
export const identifierChangeMessage = (
  input: IdentifierChangeMessageInput,
): OutgoingMessage => {
  const language = input.locale === 'fr' ? 'fr' : 'en';
  const wording = WORDING[language][input.event][input.newIdentifier.kind];
  const values = {
    app: input.appName,
    new: maskIdentifier(input.newIdentifier),
    when: whenOf(input.settlesAt),
    link: input.link ?? '',
  };
  const { kind, value } = input.to;
  // The mask's dots are not in the GSM alphabet: a text message gets stars.
  const smsValues = { ...values, new: values.new.replace(/\u2022/g, '*') };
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
        text: fill(wording.sms, smsValues),
        sensitive: true,
      };
};

/** A notice that could not be delivered to one phone number or email. */
export interface UndeliveredIdentifierChangeNotice {
  notice: IdentifierChangeNoticeKind;
  changeId: string;
  userId: string;
  /** Which kind of identifier, never the phone number or email itself. */
  identifierKind: IdentifierKind;
  /** The failure's code, or "UNEXPECTED" for anything else. */
  reason: string;
}

export interface MessengerIdentifierChangeNoticesOptions {
  messenger: Messenger;
  appName: string;
  /** The address of the cancel link, built around its token. */
  cancelLink: (token: string) => string;
  /** Told of each message that did not go. It must not throw. */
  onUndelivered: (undelivered: UndeliveredIdentifierChangeNotice) => void;
}

/**
 * Change notices sent through core's messenger, one message to each phone
 * number and email the notice names. A message that does not go is
 * reported and the others still go: nothing here throws, as the port asks.
 */
export const createMessengerIdentifierChangeNotices = (
  options: MessengerIdentifierChangeNoticesOptions,
): IdentifierChangeNotices => {
  const { messenger, appName, cancelLink, onUndelivered } = options;

  const sendAll = async (
    event: IdentifierChangeNoticeKind,
    notice: Parameters<IdentifierChangeNotices['cancelled']>[0],
    link?: string,
  ): Promise<void> => {
    await Promise.all(
      notice.to.map(async (to) => {
        const report = (reason: string) =>
          onUndelivered({
            notice: event,
            changeId: notice.changeId,
            userId: notice.userId,
            identifierKind: to.kind,
            reason,
          });
        try {
          const message = identifierChangeMessage({
            event,
            to,
            newIdentifier: notice.newIdentifier,
            locale: notice.locale,
            appName,
            settlesAt: notice.settlesAt,
            link,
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
    made: (notice) =>
      sendAll(
        notice.oldIdentifier ? 'changed' : 'added',
        notice,
        cancelLink(notice.cancelToken),
      ),
    cancelled: (notice) => sendAll('cancelled', notice),
  };
};
