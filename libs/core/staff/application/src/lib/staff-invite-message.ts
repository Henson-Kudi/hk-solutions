import type { EmailMessage } from '@hk/core/comms/domain';
import type { Locale } from '@hk/platform/universal';

/**
 * The words of the email that carries a staff invitation (ADR 0122), per
 * language. Like identity's messages, they live on the server until the
 * shared i18n catalog exists; Arabic falls back to English.
 *
 * The email is marked sensitive: the link in it is a secret, and must never
 * be stored or logged. It names nobody, not even the person invited: a
 * name is typed by an administrator, and the email only has to say what the
 * link is for.
 */

interface Wording {
  subject: string;
  text: string;
}

const WORDING: Record<'en' | 'fr', Wording> = {
  en: {
    subject: 'You are invited to join the {app} team',
    text: 'You are invited to join the {app} team, to work on the platform.\n\nOpen this link to choose your password and add the authenticator app:\n{link}\n\nThe link is valid for {hours} hours and works once.\n\nIf you were not expecting this, you can ignore this message, and nothing is set up.',
  },
  fr: {
    subject: "Vous êtes invité à rejoindre l'équipe {app}",
    text: "Vous êtes invité à rejoindre l'équipe {app}, pour travailler sur la plateforme.\n\nOuvrez ce lien pour choisir votre mot de passe et ajouter l'application d'authentification :\n{link}\n\nLe lien est valable {hours} heures et ne fonctionne qu'une fois.\n\nSi vous n'attendiez pas cette invitation, ignorez ce message : rien n'est créé.",
  },
};

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

export interface StaffInviteMessageInput {
  /** The work email the invitation is for. */
  to: string;
  /** The link the person opens, with the token in it. */
  link: string;
  locale: Locale;
  /** The platform's name, as staff know it: "HK". */
  appName: string;
  hours: number;
}

export const staffInviteMessage = (
  input: StaffInviteMessageInput,
): EmailMessage => {
  const wording = WORDING[input.locale === 'fr' ? 'fr' : 'en'];
  const values = {
    app: input.appName,
    link: input.link,
    hours: String(input.hours),
  };
  return {
    channel: 'email',
    to: input.to,
    subject: fill(wording.subject, values),
    text: fill(wording.text, values),
    sensitive: true,
  };
};
