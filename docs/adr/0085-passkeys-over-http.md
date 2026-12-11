# ADR 0085: Passkeys over HTTP, off until a domain is set

- **Status:** Accepted
- **Date:** 2026-12-11
- **Decided by:** Henson
- **Relates to:** ADR 0018 (passkeys), ADR 0079 (the three kinds of route), ADR 0080 (signing in
  under `/auth`), ADR 0081 (a person's own account under `/me`)

## Context

ADR 0018 built passkeys in `core/identity`: the use cases, their tables, and a verifier on
`@simplewebauthn/server` in `core/identity/infra-webauthn`. Nothing served them yet.

ADR 0018 also records that the `rpId`, the domain a passkey is bound to, is a one-way decision:
a passkey made for one domain never works for another, so changing it means every person
registers theirs again. HK's production domain is not chosen yet.

## Decision

### Seven routes, split by caller

| Route                                    | Kind    | What                                                 |
| ---------------------------------------- | ------- | ---------------------------------------------------- |
| `POST /me/passkeys/registration-options` | account | Start adding a passkey: the options for the device   |
| `POST /me/passkeys`                      | account | Add the passkey the device made, 201                 |
| `GET /me/passkeys`                       | account | The person's passkeys, oldest first, no key material |
| `PATCH /me/passkeys/:passkeyId`          | account | Rename one, 204                                      |
| `DELETE /me/passkeys/:passkeyId`         | account | Remove one, 204                                      |
| `POST /auth/sign-in/passkey-options`     | public  | Start signing in; it names no account                |
| `POST /auth/sign-in/passkey`             | public  | Sign in with the device's answer: session tokens     |

Adding and managing passkeys needs the person's own session, as the rest of `/me`. Signing in has
no session yet, as the rest of `/auth`. A person can only rename or remove their own passkeys:
the use cases look them up by the person's id.

None takes an `Idempotency-Key`, each exempt with its reason: starting a ceremony makes another
challenge that expires unused in five minutes; finishing one uses its challenge up, so a repeat is
refused and adds nothing; renaming and removing again change nothing more.

The device's answer reaches core as an object of at most 16 KiB. The contract checks only that;
every other check is the verifier's (ADR 0018).

### Off until a domain is set

Two settings, `PASSKEY_RP_ID` and `PASSKEY_ORIGINS`, set together or not at all.

- **Unset, passkeys are off.** Every passkey route answers 404 with the code
  `IDENTITY_PASSKEYS_OFF` (`PASSKEYS_OFF` in the contract), so a client can hide its buttons.
  Nobody can register a passkey on a domain that is later changed.
- **Set, the verifier is built at start**, and refuses a domain or origin that could not work or
  would be unsafe (ADR 0018), so a mistake stops the start instead of every passkey failing.
- The name a device shows for the site is `APP_NAME`.

Henson sets the real domain when HK's production domain is chosen. It should be the registrable
domain (`example.com`, not `app.example.com`) so that every subdomain shares the passkeys.

The rejected alternatives: a required setting would make every environment choose a domain now,
staging included; a default would let passkeys be registered on a domain nobody chose.

## Consequences

- The Compose stack leaves passkeys off; its e2e does not run a passkey ceremony, which needs a
  device. Core's integration tests run them with the fake verifier and device of
  `core/identity/application`; the real verifier keeps its own tests against a software
  authenticator.
- Mobile apps still need the association files of ADR 0018 on the web host before they can use
  the domain's passkeys.
- Passkeys are the first factor of the step-up to come (Henson, 2026-12-11: passkey, then an
  authenticator app, then password and a code), which will have its own ADR.
