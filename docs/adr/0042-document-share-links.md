# ADR 0042: Sharing documents by link

- **Status:** Accepted
- **Date:** 2026-12-02
- **Decided by:** Henson
- **Relates to:** ADR 0041 (layouts), plan row 3.9 (core/documents), core/identity's invite tokens

## Context

The third part of plan row 3.9. A merchant sends a customer an invoice, a quote or a receipt, and the
customer opens it without an HK account.

BizTrack had a public receipt page, `/r/<saleId>`:

- **The sale's id was the only key**, so anyone holding one sale's address held it for good.
- **It never expired, could not be revoked**, and kept no record of being opened.
- **A voided sale was shown like a valid one.**
- **Every PDF sent was stored at a permanent public address**, and never cleaned up.

## Decision

### A link is a token that cannot be guessed, and only its hash is kept

- **The token:** `hkd_` and 256 random bits in URL-safe base64, from the operating system.
- **The address:** `https://<app>/d/<token>`, shown once when the link is made.
- **Only the token's SHA-256 is stored.** A copy of the database gives no link away. A plain hash
  is enough: 2^256 tokens cannot be tried one by one.
- **Each share makes a new link.** Each can be revoked on its own, and a document may have up to 50
  links that are not revoked.

### Links work until revoked (decided by Henson)

- **A link has no expiry.** A customer finds an invoice months later.
- **Revoking is recorded and kept**, with who and when, and the link stays listed.
- **Revoking twice changes nothing.**

### What opening shows

- **The document as it is now:** the owning product answers through a `DocumentSource` port. A
  document voided after sharing is shown stamped VOIDED (ADR 0041).
- **A draft is never shared.** A document that is gone, or back to a draft, does not open.
- **One answer for every failure.** An unknown, malformed or revoked link, and a document that is
  gone, all give `DOCUMENTS_SHARE_NOT_FOUND`. The answer says nothing about which links exist.
- **Each opening is counted, with the time of the last one.** Who opened it (IP address, browser) is
  not recorded: that is personal data HK does not need.

### Finding the business behind a link

Opening a link happens before anyone knows which business it belongs to, while every business
table sits behind row-level security. So `document_share_tokens` lies outside it, like core/identity's
`invite_tokens`:

- **What it holds:** the token's hash, the tenant, the business, and the link's id. No document,
  no customer.
- **How it's written:** in the tenant transaction that makes the link, and only for that business.
- **How it's read:** in a system transaction, to learn which business to open.

The link itself, read inside its business, decides whether the document opens.
`DOCUMENTS_GLOBAL_TABLES` names this table, and only this one.

### Who may share

- **A product shares a document a person may already see.** The product checks that person's
  permission (`invoices:view` and the like). Documents makes the link and records who asked.
- **The audit records sharing and revoking, never the address.**

## Consequences

- **New use cases:** `shareDocument`, `listShares`, `revokeShare` and `openShared`. All need the
  server.
- **New tables:** `document_shares`, inside each business, and `document_share_tokens`, global.
- **Server PDFs and sending come next.** PDFs from the same page through Gotenberg (in its own
  container, with JavaScript off and every outside address blocked). Sending through WhatsApp from
  the merchant's own number first, email, and provider WhatsApp.
- **Wired with the API (row 3.11):**
  - the public `/d/<token>` route, rate-limited at the gateway;
  - each product's `DocumentSource`;
  - the public base URL.
