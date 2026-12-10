# ADR 0076: Third-party providers: our ports, HTTP adapters, and simulators

- **Status:** Accepted
- **Date:** 2026-12-10
- **Decided by:** Henson
- **Relates to:** ADR 0001 D32 (sandboxes and fakes only), ADR 0014 (file storage), ADR 0015
  (messaging ports), ADR 0040 (the fiscal-authority slot), ADR 0075 (audit heads in S3), plan
  rows 7.1 (payments) and phase 9 (UAE e-invoicing)

## Context

HK will talk to many services it does not run: object storage, email, SMS, WhatsApp, mobile money
and card payments, and e-invoicing through a fiscal authority or an accredited service provider.
Some of those are already behind ports: file storage (ADR 0014), messages (ADR 0015) and the
audit heads (ADR 0075), each with an in-memory fake and a conformance suite.

Three things push for one rule across all of them:

- **Switching provider.** A provider can raise its prices, drop a country or close. Changing it
  must be a new adapter, not a change to the application.
- **Waiting on providers.** Some do not give a sandbox until HK is verified or pays. E-invoicing
  is the clear case: an accredited service provider may want HK approved first. Development must
  not stop for that.
- **Maintaining SDKs.** A provider's SDK is a dependency to update, often with its own tree of
  packages, and new CVEs appear in them all the time. Most SDKs only wrap the provider's HTTP API.

## Decision

Henson decided each point below on 2026-12-10. They apply to every third-party service except
the database.

**1. Our port, their adapter.**

- The application layer defines the port, in HK's words, for what HK needs. A provider's names,
  data structures and status codes stay inside its adapter.
- Each provider is an adapter in its own `infra` lib (`layer:infra-node`), chosen by
  configuration.
- One conformance suite per port states what every adapter must do. An adapter is done when it
  passes it. The in-memory fake passes it too, and is what unit tests and local development use.
- The rules already set for payment providers hold for all: a timeout is UNKNOWN, never FAILED;
  intent before the call; no provider call inside a database transaction.

**2. HTTP, not the provider's SDK.**

- An adapter calls the provider's HTTP API with HK's own HTTP client (`@hk/platform/http`), with
  its timeouts, retries and redaction.
- **The exception:** a provider's package is used when doing it over HTTP is not cheap, meaning
  hard or risky to get right. The first case is S3: its request signing (SigV4), multipart
  uploads and checksums. So `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` stay, for files and
  for audit heads.
- Any exception is named in the PR that adds it, with the reason, and is confined to its adapter
  libs by a dependency-cruiser rule (below).

**3. Simulators, only where a provider is hard or costly to get.**

- Before HK goes live, a provider whose sandbox HK cannot get, or must pay for, gets a simulator.
  E-invoicing will need one, whichever provider is chosen. One that gives a free sandbox at once
  does not.
- Where someone already maintains a simulator, use it rather than build one. S3Mock covers S3.

**4. A simulator copies the provider's documentation exactly.**

- The same endpoints, request and response bodies, status codes and errors.
- Webhooks as the provider's webhook documentation specifies them: the payload, the headers, the
  signature. It also sends them late, twice and out of order, as a real provider can.
- The real adapter is pointed at it by configuration, its base URL and keys, and behaves the same
  as with the provider. Nothing in the adapter knows it is talking to a simulator.
- Where a simulator is known to differ from the provider, the difference is written next to it.
  For example, S3Mock keeps a bucket's Object Lock setting but does not enforce a lock.

**5. Simulators live on a demo branch, never merged.**

- A `demo` branch holds the simulators, each an HTTP service on its own port, and the
  configuration that points the adapters at them. It is deployed as the demo and test
  environment.
- It is never merged into `main` or promoted to staging or production. `main` is merged into it,
  one way, to keep it current.
- Staging uses the providers' sandboxes, for full demos. Production uses the providers.

## Consequences

- **`main`'s CI never runs a real adapter against a simulator.** It relies on the in-memory fakes
  and the conformance suites, and on S3Mock for S3. The demo branch is where adapter and simulator
  meet; a break there shows up when `main` is next merged into it.
- **The demo branch needs care.** Every merge from `main` may need the simulators updated, and the
  branch must never be merged back. When the branch is made, the pull-request checks can refuse
  a pull request into `main` whose head is `demo`.
- **A simulator is only as good as our reading of the docs.** The conformance suite run against
  the sandbox in staging is what keeps it honest.
- **The dependency-cruiser rule is widened.** `vendor-sdk-only-in-adapter` covered Stripe's
  packages only. It now also confines the AWS SDK to the `infra-s3` libs. Test files may import
  it, to set up the provider's state, such as making a bucket with Object Lock on. A future
  exception adds its package and its libs to the rule.
- **No new provider code here.** Payments (row 7.1), messages (when a provider is chosen) and
  e-invoicing (row 5, phase 9) follow these rules when they are built. The plan's
  `payments-stripe` will use Stripe's HTTP API, not its SDK.
