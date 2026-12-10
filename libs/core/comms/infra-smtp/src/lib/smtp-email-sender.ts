import type { EmailSender, SendReceipt } from '@hk/core/comms/application';
import {
  COMMS_ERRORS,
  commsError,
  validateMessage,
  type EmailMessage,
} from '@hk/core/comms/domain';
import { systemClock, type Clock } from '@hk/platform/universal';
import { createTransport } from 'nodemailer';

/**
 * Sends email over SMTP (ADR 0083). Locally, to Mailpit, which keeps every
 * message for reading in its web page and API and delivers none. Which SMTP
 * service sends HK's email for real is decided with the other providers,
 * before staging.
 *
 * nodemailer speaks SMTP: a protocol, not a provider's API, and one that
 * is risky to write by hand (ADR 0076). It is imported here and nowhere
 * else (.dependency-cruiser.cjs).
 */
export interface SmtpEmailSenderOptions {
  /**
   * Where to connect: smtp://host:port, or smtps://host:port for TLS from
   * the first byte. A user name and password go in the URL, percent-encoded.
   */
  url: string;
  /** Who the email is from: "HK <no-reply@example.com>". */
  from: string;
  /**
   * Refuse to send unless the connection is encrypted: smtps://, or
   * smtp:// upgraded with STARTTLS. True unless set false, which only a
   * local catcher such as Mailpit should need.
   */
  requireTls?: boolean;
  /** How long to wait to connect, for the greeting, and for each answer. */
  timeoutMs?: number;
  clock?: Clock;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** What nodemailer puts on an error. Its message is never used: it can hold the address. */
interface SmtpFailure {
  code?: string;
  responseCode?: number;
  syscall?: string;
}

const failureOf = (error: unknown): SmtpFailure =>
  typeof error === 'object' && error !== null ? (error as SmtpFailure) : {};

/**
 * What a failure means for the caller (ADR 0083):
 *
 * - The server said no for good (5xx), would not let us sign in, or offers
 *   no encryption when it is required: PROVIDER_REJECTED. Retrying will not
 *   help; a setting or the message must change.
 * - The server said "try later" (4xx), or refused the connection:
 *   PROVIDER_UNAVAILABLE. Nothing was sent.
 * - Anything else, a timeout above all: DELIVERY_UNKNOWN. nodemailer does
 *   not say reliably how far a timed-out send got (it names every phase
 *   "CONN"), so the message may have gone, and it is never reported failed.
 */
const asCommsError = (error: unknown) => {
  const { code, responseCode, syscall } = failureOf(error);
  if (code === 'EAUTH') {
    return commsError(COMMS_ERRORS.PROVIDER_REJECTED, 'email', {
      reason: 'smtp_auth',
    });
  }
  if (code === 'ETLS') {
    return commsError(COMMS_ERRORS.PROVIDER_REJECTED, 'email', {
      reason: 'smtp_tls',
    });
  }
  if (typeof responseCode === 'number' && responseCode >= 500) {
    return commsError(COMMS_ERRORS.PROVIDER_REJECTED, 'email', {
      reason: `smtp_${responseCode}`,
    });
  }
  if (typeof responseCode === 'number' && responseCode >= 400) {
    return commsError(COMMS_ERRORS.PROVIDER_UNAVAILABLE, 'email', {
      reason: `smtp_${responseCode}`,
    });
  }
  // The connection was never made: nothing can have been sent.
  if ((code === 'ESOCKET' && syscall === 'connect') || code === 'EDNS') {
    return commsError(COMMS_ERRORS.PROVIDER_UNAVAILABLE, 'email', {
      reason: 'smtp_connect',
    });
  }
  return commsError(COMMS_ERRORS.DELIVERY_UNKNOWN, 'email');
};

export const createSmtpEmailSender = (
  options: SmtpEmailSenderOptions,
): EmailSender => {
  const url = new URL(options.url);
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') {
    throw new Error('The SMTP URL must start with smtp:// or smtps://.');
  }
  const secure = url.protocol === 'smtps:';
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const clock = options.clock ?? systemClock;
  const transport = createTransport({
    host: url.hostname,
    port: url.port ? Number(url.port) : secure ? 465 : 587,
    secure,
    requireTLS: !secure && options.requireTls !== false,
    auth: url.username
      ? {
          user: decodeURIComponent(url.username),
          pass: decodeURIComponent(url.password),
        }
      : undefined,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    // nodemailer logs nothing: what is logged is HK's to decide.
    logger: false,
    debug: false,
  });

  return {
    channel: 'email',
    async send(message: EmailMessage): Promise<SendReceipt> {
      const checked = validateMessage(message);
      if (!checked.ok) {
        throw checked.error;
      }
      if (checked.value.channel !== 'email') {
        throw commsError(COMMS_ERRORS.MESSAGE_INVALID, 'email', {
          reason: 'wrong_channel',
        });
      }
      const { to, subject, text, html } = checked.value;
      try {
        const info = await transport.sendMail({
          from: options.from,
          to,
          subject,
          text,
          ...(html === undefined ? {} : { html }),
        });
        return {
          channel: 'email',
          providerMessageId: String(info.messageId),
          acceptedAt: clock.now().toISOString(),
        };
      } catch (error) {
        // The original error is dropped on purpose: its message can name
        // the address.
        throw asCommsError(error);
      }
    },
  };
};
