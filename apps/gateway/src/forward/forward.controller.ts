import type { IncomingMessage, ServerResponse } from 'node:http';
import { GATEWAY_FORWARD_SCOPE } from '@hk/contracts/core-api';
import { AppError, notFound } from '@hk/platform/errors';
import type { TokenSigner } from '@hk/platform/internal-auth';
import { IdempotencyExempt, currentRequestId } from '@hk/platform/nest';
import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import type { Route, RouteTable } from '../app/route-table';
import {
  ADMISSIONS,
  FORWARDER,
  LIMITS,
  ROUTES,
  SERVICE_URLS,
  SIGNER,
  TRUSTED_PROXY_HOPS,
} from '../app/tokens';
import { clientAddressOf } from '@hk/platform/edge';
import type { RateLimits } from '../limits/rate-limits';
import type { Admissions } from './admissions';
import type { Forwarder } from './forwarder';
import { refreshCookieExchange } from './refresh-cookie';
import { GATEWAY_ERRORS, accessTokenOf, modeOf, placeOf } from './request';

/** As Express hands a request over: the URL as the client wrote it. */
type PublicRequest = IncomingMessage & { originalUrl?: string };

/**
 * Every request from the outside (plan section 13.1, ADR 0070, ADR 0079).
 * In order:
 *
 * 1. Which service owns the address?                 none: 404
 * 2. What does its route need? (ADR 0079)
 *    - public: nothing. The address is counted       too often: 429
 *      against a stricter limit.
 *    - account: a session. Core is asked whose it    not said: 401
 *      is.                                            no: its own 401
 *    - business: a session and a business. Core      not said: 401, 400
 *      is asked whether the request may go           no: its own answer,
 *      through (session, member, business,               401, 403, 404, 402
 *      branch, product).
 * 3. Is that service here?                           no: 503
 * 4. A token for the service is minted, good for 60 seconds, and the
 *    request is sent on with it in place of the client's own: the gateway's
 *    own for a public route, a person token for an account route, a user
 *    token for a business route. The answer comes back as the service gave
 *    it.
 *
 * The gateway reads no body: what the client sent is passed on as it comes.
 * The one exception is a web client's refresh token (ADR 0131): on core's
 * sign-in, refresh and sign-out routes, a request with the header has the
 * token moved between the body and an httpOnly cookie.
 */
@Controller()
export class ForwardController {
  constructor(
    @Inject(ROUTES) private readonly routes: RouteTable,
    @Inject(ADMISSIONS) private readonly admissions: Admissions,
    @Inject(SIGNER) private readonly signer: TokenSigner,
    @Inject(SERVICE_URLS)
    private readonly serviceUrls: Readonly<Record<string, string>>,
    @Inject(FORWARDER) private readonly forwarder: Forwarder,
    @Inject(LIMITS) private readonly limits: RateLimits,
    @Inject(TRUSTED_PROXY_HOPS) private readonly trustedProxyHops: number,
  ) {}

  @All('v1/*path')
  @IdempotencyExempt(
    'it forwards the request: the service behind it decides what a repeat does',
  )
  async forward(
    @Req() request: PublicRequest,
    @Res() response: ServerResponse,
  ): Promise<void> {
    // Before anything else, and whatever is asked for: an address that
    // asks too often costs nothing more than this count.
    const address = clientAddressOf(request, this.trustedProxyHops);
    if (address !== undefined) {
      await this.limits.countAddress(address);
    }

    // As the client wrote it. Parsing it as a URL would tidy ".." away, and
    // the table must see what the service would be sent.
    const written = request.originalUrl ?? request.url ?? '';
    const at = written.indexOf('?');
    const path = at === -1 ? written : written.slice(0, at);
    const query = at === -1 ? '' : written.slice(at);

    const match = this.routes.match(path);
    if (match === undefined) {
      throw notFound();
    }
    const { route, upstreamPath } = match;

    const token = await this.admit(route, request, address);

    const target = this.serviceUrls[route.service];
    if (target === undefined) {
      throw new AppError(
        GATEWAY_ERRORS.SERVICE_NOT_DEPLOYED,
        503,
        'This part of the product is not available here.',
      );
    }

    const exchange =
      route.service === 'core'
        ? await refreshCookieExchange(upstreamPath, request)
        : undefined;

    const requestId = currentRequestId();
    await this.forwarder.forward(request, response, {
      target,
      path: `${upstreamPath}${query}`,
      token,
      ...(address === undefined ? {} : { clientAddress: address }),
      ...(requestId === undefined ? {} : { requestId }),
      ...(exchange === undefined ? {} : { exchange }),
    });
  }

  /**
   * Lets the request in as its route says (ADR 0079), and mints the token
   * the service is given with it. Throws the refusal the client is to hear.
   */
  private async admit(
    route: Route,
    request: PublicRequest,
    address: string | undefined,
  ): Promise<string> {
    switch (route.kind) {
      case 'public': {
        // Nobody to count but the address: a stricter count, as well as
        // the one every request has had.
        if (address !== undefined) {
          await this.limits.countPublicAddress(address);
        }
        return this.signer.serviceToken({
          audience: route.service,
          scopes: [GATEWAY_FORWARD_SCOPE],
        });
      }
      case 'account': {
        const session = await this.admissions.authenticate(
          accessTokenOf(request.headers),
        );
        // Now that it is known who asks: only core can say whose session
        // a token is.
        await this.limits.countPerson(session.userId);
        return this.signer.personToken({
          audience: route.service,
          userId: session.userId,
          sessionId: session.sessionId,
          signedInAt: session.signedInAt,
          // Core refuses what such a session may not do (ADR 0094).
          setupOnly: session.setupOnly,
        });
      }
      case 'business': {
        // Who is asking comes before where: without a token, a 401 and not
        // a 400.
        const accessToken = accessTokenOf(request.headers);
        const place = placeOf(request.headers);
        const admitted = await this.admissions.admit({
          accessToken,
          businessId: place.businessId,
          branchId: place.branchId,
          product: route.product,
          mode: modeOf(request.method),
        });
        await this.limits.countPerson(admitted.userId);
        return this.signer.userToken({
          audience: route.service,
          userId: admitted.userId,
          tenantId: admitted.tenantId,
          businessId: admitted.businessId,
          // A step-up token is bound to the session (ADR 0086).
          sessionId: admitted.sessionId,
          ...(admitted.branchId === null
            ? {}
            : { branchId: admitted.branchId }),
          permissions: admitted.permissions,
        });
      }
    }
  }
}
