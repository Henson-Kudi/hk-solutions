import type { Locale } from '@hk/platform/universal';

/**
 * Sending a document to a customer (ADR 0044).
 *
 * What is sent is always a link (ADR 0042), never a file: by the
 * merchant's own WhatsApp or mail app, with the message filled in, or by
 * HK through a provider.
 */

/** How a document goes out. `own_*` open the merchant's own app. */
export const SEND_CHANNELS = [
  'own_whatsapp',
  'own_email',
  'whatsapp',
  'email',
] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

/**
 * PREPARED  the merchant was given the message to send themselves; whether
 *           they sent it is not known to HK.
 * PENDING   recorded, the provider not yet answered.
 * ACCEPTED  the provider accepted it. Accepted is not delivered.
 * FAILED    nothing was sent.
 * UNKNOWN   the provider did not answer in time: it may have gone out. It
 *           is never sent again on its own.
 */
export type SendStatus =
  'PREPARED' | 'PENDING' | 'ACCEPTED' | 'FAILED' | 'UNKNOWN';

/** One sending of a document, kept for the business to see. */
export interface DocumentSend {
  id: string;
  /** The caller's id for this sending: asked again, the same sending. */
  requestId: string;
  documentType: string;
  documentId: string;
  /** The link made for it, revocable on its own. */
  linkId: string;
  channel: SendChannel;
  /** The address, masked: "+237•••••001". Null when the merchant chose it in their own app. */
  to: string | null;
  status: SendStatus;
  /** Why it failed: a comms error code. */
  errorCode: string | null;
  /** The provider's id for the message, once accepted. */
  providerMessageId: string | null;
  createdBy: string | null;
  createdAt: string;
  settledAt: string | null;
}

/** The WhatsApp template HK sends a document with. Its blanks: the business, the document, the link. */
export const DOCUMENT_WHATSAPP_TEMPLATE = 'document_share';

/** The most of a business's name put in a message. */
export const MESSAGE_NAME_MAX = 60;

interface Wording {
  subject: string;
  text: string;
  someBusiness: string;
}

const WORDING: Record<'en' | 'fr', Wording> = {
  en: {
    subject: '{document} from {business}',
    text: '{business}: here is your {document}.\n{link}',
    someBusiness: 'A business',
  },
  fr: {
    subject: '{document} de {business}',
    text: '{business} : voici votre {document}.\n{link}',
    someBusiness: 'Une entreprise',
  },
};

/** A name made safe for a message: one line, single spaces, cut short. */
export const nameForMessage = (name: string, locale: Locale): string => {
  const cleaned = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned === ''
    ? WORDING[locale === 'fr' ? 'fr' : 'en'].someBusiness
    : Array.from(cleaned).slice(0, MESSAGE_NAME_MAX).join('').trim();
};

export interface ShareMessageInput {
  locale: Locale;
  businessName: string;
  /** "Facture", "Invoice". */
  title: string;
  /** The document's number, or null when it has none yet. */
  number: string | null;
  url: string;
}

export interface ShareMessage {
  subject: string;
  text: string;
  /** The template's blanks, in order: the business, the document, the link. */
  parameters: [string, string, string];
}

/** The words that go with a shared document. */
export const shareMessageOf = (input: ShareMessageInput): ShareMessage => {
  const wording = WORDING[input.locale === 'fr' ? 'fr' : 'en'];
  const business = nameForMessage(input.businessName, input.locale);
  const document =
    input.number === null ? input.title : `${input.title} ${input.number}`;
  const values: Record<string, string> = {
    business,
    document,
    link: input.url,
  };
  // One pass: a name that looks like a blank is never filled in itself.
  const fill = (template: string): string =>
    template.replace(
      /\{(business|document|link)\}/g,
      (_match, key: string) => values[key] ?? '',
    );
  return {
    subject: fill(wording.subject),
    text: fill(wording.text),
    parameters: [business, document, input.url],
  };
};

/**
 * Opens the merchant's own WhatsApp with the message filled in, to the
 * customer's number (E.164) or, with none, to whoever they pick.
 */
export const whatsappLinkOf = (phone: string | null, text: string): string =>
  `https://wa.me/${phone === null ? '' : phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;

/** Opens the merchant's own mail app with the message filled in. */
export const mailtoLinkOf = (
  email: string | null,
  subject: string,
  text: string,
): string =>
  `mailto:${email === null ? '' : encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
