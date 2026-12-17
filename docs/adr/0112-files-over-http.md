# ADR 0112: Files over HTTP

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decided by:** Henson: a file is read only through what owns it; whoever uploaded a file sees
  what it is, never its bytes, so nothing needs to track whether it has been attached; an upload is
  exempt from idempotency.
- **Relates to:** ADR 0074 (clearing up after files), ADR 0076 (providers; S3 is the one package
  allowed), ADR 0107 (contacts and their KYC), ADR 0111 (document style, which left the logo for
  this ADR)

## Context

core/files stores files: it checks a file's type from its bytes, keeps its size limit while the
bytes pass and leaves nothing behind when an upload fails. Core's worker clears up after uploads
that never finish. But no route reached it: a business could not upload its logo, and a contact's
identity document could name files nobody could store.

Some files are sensitive. A scan of an identity card must reach only whoever may see the contact's
KYC, and a cashier who has the file's id must not get the scan with it.

## Decision

- **Routes.**

  | Route                                        | Does                                        | Needs                           |
  | -------------------------------------------- | ------------------------------------------- | ------------------------------- |
  | `POST /files?purpose=&name=`                 | stores the request body as a file           | a member of the business        |
  | `GET /files/:fileId`                         | what the file is: name, type, size, SHA-256 | to have uploaded it             |
  | `GET /documents/style/logo`                  | the style's logo                            | `documents:view`                |
  | `GET /contacts/:contactId/kyc/files/:fileId` | a scan or photo the contact's KYC names     | `contacts:view`, `contacts:kyc` |

- **An upload is the bytes**, as the request body, with the type in `Content-Type`; not a form.
  Nothing parses it: it is streamed from the gateway, through core, to the object store, and never
  held whole. A person may upload an `image` (PNG, JPEG, WebP, GIF, 5 MB) or an `attachment` (PDF,
  PNG, JPEG, WebP, DOCX, XLSX, 10 MB). Imports and exports are made by core, not uploaded here.
- **Any member may upload.** What a file is used for is its owner's to allow: the style's logo
  needs `documents:configure`, a KYC scan `contacts:kyc`.
- **No route reads a file by its id.** The bytes are read through what owns the file, which checks
  its own permission and that it names that file. A file of the business that the KYC does not
  name is not found under the contact; a member whose role does not see KYC is not found either,
  whatever their token says.
- **The uploader sees what the file is, never its bytes.** The app that sent the bytes has them, so
  it can show a preview itself. For anyone else, even the owner of the business, `GET /files/:id`
  is not found. So nothing records whether a file has been taken up by an owner: no migration.
- **Not idempotent** (`@IdempotencyExempt`). The request fingerprint (ADR 0089) is made from the
  query and a JSON body; it cannot see streamed bytes. Under one key, a retry with other bytes
  would get the first file back unnoticed. A retry stores another copy instead, and the app keeps
  the id it was answered.
- **Refusals**: a type not taken here, or bytes that are not their type, **415**; past the size
  limit, **413**, and the upload stops without reading the rest, so a client may see the
  connection closed first; an empty file **422**. Core without an object store answers **503**
  (`FILES_UNAVAILABLE`).
- **A file sent back** streams, with its type, `nosniff`, a Content-Security-Policy that runs
  nothing (`default-src 'none'; sandbox`) and `Cache-Control: private, no-store`. An image is
  `inline`, anything else `attachment`, with its name in ASCII and in UTF-8 (RFC 6266).
- **The logo is on the sample** (ADR 0111): read before the page's transaction, as a data URL, the
  only kind of image the page's policy loads. A logo since removed shows as none.
- **Configuration**: core takes `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and
  `S3_SECRET_ACCESS_KEY`, as core-worker does and with the same bucket. Bucket and region go
  together, and so do the two keys. Left out, core stores no file. The local stack sets them.

## Consequences

- A business can upload its logo and see it on its documents; a contact's KYC can hold scans.
- A file uploaded and never taken up by an owner stays stored. Clearing those up is a later
  change, as is a quota on a business's storage.
- Reading a KYC scan is not yet written to the audit trail.
- A new owner of files (an item's picture, an expense's receipt) adds its own read route.
