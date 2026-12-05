import type { IncomingMessage, ServerResponse } from 'node:http';
import { AppError, notFound } from '@hk/platform/errors';
import type { TokenSigner } from '@hk/platform/internal-auth';
import { IdempotencyExempt, currentRequestId } from '@hk/platform/nest';
import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import type { RouteTable } from '../app/route-table';
import {
  ADMISSIONS,
  FORWARDER,
  LIMITS,
  ROUTES,
  SERVICE_URLS,
  SIGNER,
  TRUSTED_PROXY_HOPS,
} from '../app/tokens';
import { clientAddressOf } from '../limits/client-address';
import type { RateLimits } from '../limits/rate-limits';
import type { Admissions } from './admissions';
import type { Forwarder } from './forwarder';
import { GATEWAY_ERRORS, accessTokenOf, modeOf, placeOf } from './request';

/** As Express hands a request over: the URL as the client wrote it. */
type PublicRequest = IncomingMessage & { originalUrl?: string };

/**
 * Every request from the outside (plan section 13.1, ADR 0070). In order:
 *
 * 1. Which service owns the address?                 none: 404
 * 2. Who is asking, and in which business?           not said: 401, 400
 * 3. May the request go through? Core is asked       no: its own answer,
 *    (session, member, business, branch, product).       401, 403, 404, 402
 * 4. Is that service here?                           no: 503
 * 5. A token for the service is minted, good for 60 seconds, and the
 *    request is sent on with it in place of the client's own. The answer
 *    comes back as the service gave it.
 *
 * The gateway reads no body: what the client sent is passed on as it comes.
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

    const accessToken = accessTokenOf(request.headers);
    const place = placeOf(request.headers);
    const admitted = await this.admissions.admit({
      accessToken,
      businessId: place.businessId,
      branchId: place.branchId,
      product: route.product,
      mode: modeOf(request.method),
    });

    // Now that it is known who asks. Core has been asked by then: it is
    // the only one who can say whose session a token is.
    await this.limits.countPerson(admitted.userId);

    const target = this.serviceUrls[route.service];
    if (target === undefined) {
      throw new AppError(
        GATEWAY_ERRORS.SERVICE_NOT_DEPLOYED,
        503,
        'This part of the product is not available here.',
      );
    }

    const userToken = await this.signer.userToken({
      audience: route.service,
      userId: admitted.userId,
      tenantId: admitted.tenantId,
      businessId: admitted.businessId,
      ...(admitted.branchId === null ? {} : { branchId: admitted.branchId }),
      permissions: admitted.permissions,
    });
    const requestId = currentRequestId();
    await this.forwarder.forward(request, response, {
      target,
      path: `${upstreamPath}${query}`,
      userToken,
      ...(address === undefined ? {} : { clientAddress: address }),
      ...(requestId === undefined ? {} : { requestId }),
    });
  }
}
