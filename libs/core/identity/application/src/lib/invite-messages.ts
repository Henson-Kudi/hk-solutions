import type { Channel, OutgoingMessage } from '@hk/core/comms/domain';
import type { Identifier } from '@hk/core/identity/domain';
import type { Locale } from '@hk/platform/universal';

/**
 * The words of an invite message, per language.
 *
 * Like the one-time code wording, these live on the server until the shared
 * i18n catalog exists (client/i18n, plan phase 4). Arabic falls back to
 * English until it is written by a speaker.
 *
 * Every message is marked sensitive: the link in it is a secret, and must
 * never be stored or logged.
 */

interface Wording {
  sms: string;
  emailSubject: string;
  emailText: string;
  /** Used when the business's name is not known. */
  someBusiness: string;
}

const WORDING: Record<'en' | 'fr', Wording> = {
  en: {
    sms: '{app}: {business} invites you to join their team. Open {link} to accept. Valid for {days} days.',
    emailSubject: '{business} invites you to join their team on {app}',
    emailText:
      '{business} invites you to join their team on {app}.\n\nOpen this link to accept:\n{link}\n\nThe link is valid for {days} days and works once. You will be asked to sign in, or to create an account, with the address this message was sent to.\n\nIf you were not expecting this, you can ignore this message.',
    someBusiness: 'A business',
  },
  fr: {
    sms: '{app} : {business} vous invite à rejoindre son équipe. Ouvrez {link} pour accepter. Valable {days} jours.',
    emailSubject: '{business} vous invite à rejoindre son équipe sur {app}',
    emailText:
      "{business} vous invite à rejoindre son équipe sur {app}.\n\nOuvrez ce lien pour accepter :\n{link}\n\nLe lien est valable {days} jours et ne fonctionne qu'une fois. Vous devrez vous connecter, ou créer un compte, avec l'adresse à laquelle ce message a été envoyé.\n\nSi vous n'attendiez pas cette invitation, ignorez ce message.",
    someBusiness: 'Une entreprise',
  },
};

/** The WhatsApp template of an invite. Its blanks: the business, the link, the days. */
export const INVITE_WHATSAPP_TEMPLATE = 'team_invite';

/** The most of a business's name that is put in a message. */
export const INVITE_BUSINESS_NAME_MAX = 40;

/**
 * A business's name made safe to put in a message: one line, single spaces,
 * and cut to a length that keeps an SMS short. The name is typed by the
 * business, so it is treated as text from outside.
 */
export const businessNameForMessage = (name: string | null): string | null => {
  const cleaned = (name ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return null;
  return Array.from(cleaned).slice(0, INVITE_BUSINESS_NAME_MAX).join('').trim();
};

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

export interface InviteMessageInput {
  channel: Channel;
  identifier: Identifier;
  /** The link the person opens, with the token in it. */
  link: string;
  /** The business's name, or null when it is not known. */
  businessName: string | null;
  locale: Locale;
  /** The product's name, as the person knows it. */
  appName: string;
  days: number;
}

/**
 * Builds the message carrying an invite on one channel, or null when the
 * channel cannot reach that kind of identifier (an SMS to an email address).
 */
export const inviteMessage = (
  input: InviteMessageInput,
): OutgoingMessage | null => {
  const language = input.locale === 'fr' ? 'fr' : 'en';
  const wording = WORDING[language];
  const business =
    businessNameForMessage(input.businessName) ?? wording.someBusiness;
  const values = {
    app: input.appName,
    business,
    link: input.link,
    days: String(input.days),
  };
  const { kind, value } = input.identifier;

  if (input.channel === 'email' && kind === 'email') {
    return {
      channel: 'email',
      to: value,
      subject: fill(wording.emailSubject, values),
      text: fill(wording.emailText, values),
      sensitive: true,
    };
  }
  if (input.channel === 'sms' && kind === 'phone') {
    return {
      channel: 'sms',
      to: value,
      text: fill(wording.sms, values),
      sensitive: true,
    };
  }
  if (input.channel === 'whatsapp' && kind === 'phone') {
    return {
      channel: 'whatsapp',
      to: value,
      template: INVITE_WHATSAPP_TEMPLATE,
      language,
      parameters: [business, input.link, String(input.days)],
      sensitive: true,
    };
  }
  return null;
};
