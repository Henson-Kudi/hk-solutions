# ADR 0044: Sending documents to customers

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0042 (share links), ADR 0043 (PDFs), core/comms, plan row 3.9

## Context

The last part of core/documents in plan row 3.9: getting a document to a customer by WhatsApp or
email.

BizTrack sent receipts by email, with the PDF inline, and by WhatsApp through an unofficial gateway,
falling back to a text with a link:

- **A missing address was skipped silently.**
- **Each notification row stored the whole PDF.**
- **Offline, the desktop opened `wa.me` or `mailto:`.**

What HK has:

- **core/comms email is plain text**, with no attachment.
- **core/comms WhatsApp sends only templates approved in advance.**
- **No provider is chosen yet.** Each channel has a fake sender.

## Decision

### What is sent is a link

A sending makes its own share link (ADR 0042), and the message carries it. No file is attached or
stored. The customer opens the page, and can download the PDF from it (ADR 0043).

### The merchant's own number first (decided by Henson)

- **`prepareSend`** gives the message, the link, and an address that opens the merchant's own app
  with the message filled in:
  - `https://wa.me/<number>?text=…` for WhatsApp;
  - `mailto:` for email.
- **It's free, and comes from a number the customer knows.**
- **The customer's address is optional.** Without it, the merchant picks the customer in the app.
- **HK cannot know whether the merchant sent it.** The sending is recorded as PREPARED.
- **The link's address is shown once**, so a request id used before is refused here.

### Through HK's provider

**`sendDocument`** sends the link by email, or by the WhatsApp template `document_share`, in the
customer's language. The template's blanks are the business, the document and the link, and it
must be approved by WhatsApp when a provider is chosen. This is what reminders will use.

- **A missing or malformed address is refused** (`DOCUMENTS_FIELD_INVALID`), never skipped.
- **The sending is recorded first, as PENDING, in one unit of work with its link.** The provider is
  called outside any transaction, and the outcome saved after.
- **Each message is marked `sensitive`**, because its link is a secret a sender must not store or
  log.

How a sending ends:

| The provider                        | Status   | The link                         |
| ----------------------------------- | -------- | -------------------------------- |
| Accepted the message                | ACCEPTED | stays open                       |
| Refused it, or could not be reached | FAILED   | revoked: nothing went out        |
| Did not answer in time              | UNKNOWN  | stays open: it may have gone out |

- **An UNKNOWN sending is never sent again on its own.**
- **A sending still PENDING when asked again** (the server stopped before saving the outcome)
  answers UNKNOWN.
- **A request id asked again gives the same sending**, and no second message.
- **A request id reused for another document, channel or address is refused**
  (`DOCUMENTS_SEND_MISMATCH`).
- **`sendDocument` throws only for what is wrong with the request.** How the provider answered is in
  the sending it returns.

### What is kept

- **Each sending records:** its channel, status, error code, the provider's message id, who asked,
  and when.
- **The address is stored masked** (`+237•••••001`, `c•••@example.com`), never whole. The table
  refuses a value with no mask in it.
- **The message and the link's address are not kept.** The audit records the channel only.

### Who may send

A product sends a document a person may already see, and passes who asked, as for sharing.

## Consequences

- **`core/documents/application` now depends on core/comms**, as core/identity does.
- **A new table, `document_sends`**, inside each business.
- **"Accepted" is not "delivered".** Delivery reports from providers are not handled yet. They come
  with the first real provider.
- **SMS is not offered for documents**: a link in an SMS costs per message and looks like spam. It
  can be added as a channel.
- **A failed sending is not retried automatically.** The person sends again with a new request id.
  Automatic retries belong with reminders (row 5.3).
- **core/documents of row 3.9 is complete:** numbering, layouts, sharing, PDFs and sending. Next are
  core/entitlements and core/billing.
