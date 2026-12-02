import type { Messenger } from '@hk/core/comms/application';
import {
  maskEmail,
  maskPhone,
  parseEmailAddress,
  parsePhoneNumber,
  retryAdviceOf,
  type OutgoingMessage,
} from '@hk/core/comms/domain';
import {
  DOCUMENT_ERRORS,
  DOCUMENT_WHATSAPP_TEMPLATE,
  mailtoLinkOf,
  parseDocumentType,
  shareMessageOf,
  titleOf,
  whatsappLinkOf,
  type DocumentSend,
  type SendChannel,
  type ShareMessage,
} from '@hk/core/documents/domain';
import {
  DomainError,
  isDomainError,
  type DomainErrorKind,
  type Locale,
} from '@hk/platform/universal';
import type {
  BusinessScope,
  DocumentSource,
  DocumentsAudit,
  DocumentsClock,
  DocumentsUnitOfWork,
  SendRepository,
} from './ports';
import type { SharingService } from './sharing';

/**
 * Sending documents to customers (ADR 0044).
 *
 * Each sending makes its own link, so it can be revoked for that customer
 * alone. A provider is never called inside a database transaction: the
 * sending is recorded first, the provider called, and the outcome saved
 * after. A provider that does not answer in time leaves the sending
 * UNKNOWN: it may have gone out, and is never sent again on its own.
 */
export const SENDING_USE_CASES = {
  prepareSend: { name: 'core.documents.prepare_send', offline: false },
  sendDocument: { name: 'core.documents.send', offline: false },
  listSends: { name: 'core.documents.list_sends', offline: false },
} as const;

export interface SendingOptions {
  sends: SendRepository;
  sharing: SharingService;
  source: DocumentSource;
  messenger: Messenger;
  unitOfWork: DocumentsUnitOfWork;
  clock: DocumentsClock;
  /** Makes sending ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: DocumentsAudit;
}

interface Request {
  scope: BusinessScope;
  /** The person the product acts for; the product has checked they may see the document. */
  actorUserId: string | null;
  /** The caller's id for this sending: asked again, the same sending, and no second message. */
  requestId: string;
  documentType: string;
  documentId: string;
}

/** What the merchant's own app is opened with. */
export interface PreparedSend {
  send: DocumentSend;
  url: string;
  subject: string;
  text: string;
  /** Opens WhatsApp or the mail app with the message filled in. */
  appLink: string;
}

export interface SendingService {
  /**
   * The message and link for the merchant to send from their own WhatsApp
   * or mail app. `to` is optional: without it they pick the customer in
   * the app. Asked again with the same request id, it is refused: the
   * link's address is shown once.
   */
  prepareSend(
    input: Request & {
      channel: 'own_whatsapp' | 'own_email';
      to?: string | null;
    },
  ): Promise<PreparedSend>;
  /**
   * Sends the link through HK's provider. It answers how the sending
   * ended, and throws only for what was wrong with the request itself.
   */
  sendDocument(
    input: Request & { channel: 'whatsapp' | 'email'; to: unknown },
  ): Promise<DocumentSend>;
  listSends(input: {
    scope: BusinessScope;
    documentType: string;
    documentId: string;
  }): Promise<DocumentSend[]>;
}

const failure = (
  code: string,
  message: string,
  kind: DomainErrorKind,
  details?: Record<string, string | number | boolean | null>,
): DomainError => new DomainError(code, message, { kind, details });

const invalid = (field: string, reason: string): DomainError =>
  failure(
    DOCUMENT_ERRORS.FIELD_INVALID,
    'A field is not valid.',
    'validation',
    {
      field,
      reason,
    },
  );

export const createSending = (options: SendingOptions): SendingService => {
  const { sends, sharing, source, messenger, unitOfWork, clock, newId, audit } =
    options;

  const requestIdOf = (value: unknown): string => {
    if (typeof value !== 'string' || value === '' || value.length > 64) {
      throw invalid('requestId', 'required');
    }
    return value;
  };

  /** The address as its channel wants it, or a refusal: never skipped silently. */
  const addressOf = (channel: SendChannel, to: unknown): string => {
    const parsed =
      channel === 'whatsapp' || channel === 'own_whatsapp'
        ? parsePhoneNumber(to)
        : parseEmailAddress(to);
    if (!parsed.ok) throw invalid('to', 'invalid');
    return parsed.value;
  };

  const maskOf = (channel: SendChannel, address: string): string =>
    channel === 'whatsapp' || channel === 'own_whatsapp'
      ? maskPhone(address)
      : maskEmail(address);

  /**
   * Makes the link and records the sending, in one unit of work. The
   * link's address exists only here, so the message is built here too.
   */
  const record = (
    input: Request,
    channel: SendChannel,
    address: string | null,
    status: 'PREPARED' | 'PENDING',
  ): Promise<{
    send: DocumentSend;
    message: ShareMessage;
    url: string;
    locale: Locale;
  }> =>
    unitOfWork.tenant(input.scope, async () => {
      const documentType = parseDocumentType(input.documentType);
      if (!documentType.ok) throw documentType.error;
      const shared = await sharing.shareDocument({
        scope: input.scope,
        actorUserId: input.actorUserId,
        documentType: documentType.value,
        documentId: input.documentId,
      });
      const found = await source.contentOf(
        documentType.value,
        input.documentId,
      );
      if (!found) {
        throw failure(
          DOCUMENT_ERRORS.DOCUMENT_NOT_FOUND,
          'There is no such document.',
          'not-found',
        );
      }
      const send: DocumentSend = {
        id: newId(),
        requestId: input.requestId,
        documentType: documentType.value,
        documentId: input.documentId,
        linkId: shared.link.id,
        channel,
        to: address === null ? null : maskOf(channel, address),
        status,
        errorCode: null,
        providerMessageId: null,
        createdBy: input.actorUserId,
        createdAt: clock.now(),
        settledAt: status === 'PREPARED' ? clock.now() : null,
      };
      await sends.insertSend(send);
      await audit?.record(input.scope, {
        actorUserId: input.actorUserId,
        action: 'create',
        entityType: 'core.document_send',
        entityId: send.id,
        // The channel, never the address or the link.
        details: {
          documentType: send.documentType,
          documentId: send.documentId,
          channel,
        },
      });
      const message = shareMessageOf({
        locale: found.locale,
        businessName: found.content.seller.name,
        title: titleOf(documentType.value, found.locale),
        number: found.content.number ?? found.content.provisionalNumber,
        url: shared.url,
      });
      return { send, message, url: shared.url, locale: found.locale };
    });

  /** The sending a request id already made, checked to be the same one. */
  const existingFor = (
    input: Request,
    channel: SendChannel,
    address: string | null,
  ): Promise<DocumentSend | null> =>
    unitOfWork.tenant(input.scope, async () => {
      const existing = await sends.findSendByRequest(input.requestId);
      if (!existing) return null;
      if (
        existing.documentType !== input.documentType ||
        existing.documentId !== input.documentId ||
        existing.channel !== channel ||
        existing.to !== (address === null ? null : maskOf(channel, address))
      ) {
        throw failure(
          DOCUMENT_ERRORS.SEND_MISMATCH,
          'This request id was used for another sending.',
          'conflict',
        );
      }
      return existing;
    });

  return {
    prepareSend: async (input) => {
      requestIdOf(input.requestId);
      const address =
        input.to === null || input.to === undefined || input.to === ''
          ? null
          : addressOf(input.channel, input.to);
      if (await existingFor(input, input.channel, address)) {
        // The link's address was shown once and is not kept.
        throw failure(
          DOCUMENT_ERRORS.SEND_MISMATCH,
          'This request id was already used: prepare a new sending.',
          'conflict',
        );
      }
      const made = await record(input, input.channel, address, 'PREPARED');
      const { subject, text } = made.message;
      return {
        send: made.send,
        url: made.url,
        subject,
        text,
        appLink:
          input.channel === 'own_whatsapp'
            ? whatsappLinkOf(address, text)
            : mailtoLinkOf(address, subject, text),
      };
    },

    sendDocument: async (input) => {
      requestIdOf(input.requestId);
      const address = addressOf(input.channel, input.to);
      const existing = await existingFor(input, input.channel, address);
      if (existing) {
        // Still PENDING: an earlier try never learnt its outcome. It may
        // have gone out, so it is not sent again.
        return existing.status === 'PENDING'
          ? { ...existing, status: 'UNKNOWN' }
          : existing;
      }
      const made = await record(input, input.channel, address, 'PENDING');
      const message: OutgoingMessage =
        input.channel === 'email'
          ? {
              channel: 'email',
              to: address,
              subject: made.message.subject,
              text: made.message.text,
              // The link is a secret: never stored or logged by a sender.
              sensitive: true,
            }
          : {
              channel: 'whatsapp',
              to: address,
              template: DOCUMENT_WHATSAPP_TEMPLATE,
              language: made.locale === 'fr' ? 'fr' : 'en',
              parameters: made.message.parameters,
              sensitive: true,
            };

      // Outside any transaction: no database lock waits on the provider.
      let settled: DocumentSend;
      try {
        const receipt = await messenger.send(message);
        settled = {
          ...made.send,
          status: 'ACCEPTED',
          providerMessageId: receipt.providerMessageId,
          settledAt: clock.now(),
        };
      } catch (error) {
        settled = {
          ...made.send,
          status: retryAdviceOf(error) === 'unknown' ? 'UNKNOWN' : 'FAILED',
          errorCode: isDomainError(error) ? error.code : null,
          settledAt: clock.now(),
        };
      }
      await unitOfWork.tenant(input.scope, async () => {
        await sends.settleSend(settled);
        // Nothing went out: the link made for it is not left open.
        if (settled.status === 'FAILED') {
          await sharing.revokeShare({
            scope: input.scope,
            actorUserId: null,
            linkId: settled.linkId,
          });
        }
      });
      return settled;
    },

    listSends: (input) =>
      unitOfWork.tenant(input.scope, () =>
        sends.listSends(input.documentType, input.documentId),
      ),
  };
};
