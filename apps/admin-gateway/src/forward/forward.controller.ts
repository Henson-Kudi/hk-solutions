import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ADMIN_GATEWAY_FORWARD_SCOPE,
  CORE_SERVICE,
} from '@hk/contracts/core-api';
import {
  accessTokenOf,
  addressKey,
  clientAddressOf,
  type Forwarder,
  type NetworkAllowlist,
  type RateLimiter,
} from '@hk/platform/edge';
import { notFound } from '@hk/platform/errors';
import type { TokenSigner } from '@hk/platform/internal-auth';
import { IdempotencyExempt, currentRequestId } from '@hk/platform/nest';
import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import type { Route, RouteTable } from '../app/route-table';
import {
  CORE_URL,
  FORWARDER,
  LIMITS,
  NETWORKS,
  ROUTES,
  SIGNER,
  STAFF_SESSIONS,
  TRUSTED_PROXY_HOPS,
} from '../app/tokens';
import type { StaffSessions } from './staff-sessions';

/** The limits the admin gateway counts (ADR 0121). */
export type AdminLimit = 'address' | 'public-address' | 'staff';

/** As Express hands a request over: the URL as the client wrote it. */
type PublicRequest = IncomingMessage & { originalUrl?: string };

/**
 * Every request of HK's staff (ADR 0121). In order:
 *
 * 1. Is the address in a network requests are taken from?   no: 404
 * 2. The address is counted.                                too often: 429
 * 3. Which route is it? Every one is core's.                 none: 404
 * 4. What does the route need?
 *    - staff-public: nothing. The address is counted         too often: 429
 *      against a stricter limit.
 *    - staff: a staff session. Core is asked whose it is.    not said: 401
 *                                                            no: its own 401
 *      The staff member is counted.                          too often: 429
 * 5. A token for core is minted, good for 60 seconds, and the request is
 *    sent on with it in place of the client's own: the admin gateway's own
 *    for a staff-public route, a staff token for a staff route.
 *
 * The admin gateway reads no body. It never mints a token of a business or
 * of a person, and core takes nothing else from it.
 */
@Controller()
export class ForwardController {
  constructor(
    @Inject(ROUTES) private readonly routes: RouteTable,
    @Inject(STAFF_SESSIONS) private readonly staffSessions: StaffSessions,
    @Inject(SIGNER) private readonly signer: TokenSigner,
    @Inject(CORE_URL) private readonly coreUrl: string,
    @Inject(FORWARDER) private readonly forwarder: Forwarder,
    @Inject(LIMITS) private readonly limits: RateLimiter<AdminLimit>,
    @Inject(NETWORKS) private readonly networks: NetworkAllowlist,
    @Inject(TRUSTED_PROXY_HOPS) private readonly trustedProxyHops: number,
  ) {}

  @All('v1/*path')
  @IdempotencyExempt('it forwards the request: core decides what a repeat does')
  async forward(
    @Req() request: PublicRequest,
    @Res() response: ServerResponse,
  ): Promise<void> {
    const address = clientAddressOf(request, this.trustedProxyHops);
    // Before anything else: from anywhere else the admin gateway is not
    // there, and says nothing of itself.
    if (!this.networks.allows(address)) {
      throw notFound();
    }
    if (address !== undefined) {
      await this.limits.count('address', addressKey(address));
    }

    // As the client wrote it. Parsing it as a URL would tidy ".." away, and
    // the table must see what core would be sent.
    const written = request.originalUrl ?? request.url ?? '';
    const at = written.indexOf('?');
    const path = at === -1 ? written : written.slice(0, at);
    const query = at === -1 ? '' : written.slice(at);

    const match = this.routes.match(path);
    if (match === undefined) {
      throw notFound();
    }

    const token = await this.admit(match.route, request, address);

    const requestId = currentRequestId();
    await this.forwarder.forward(request, response, {
      target: this.coreUrl,
      path: `${match.upstreamPath}${query}`,
      token,
      ...(address === undefined ? {} : { clientAddress: address }),
      ...(requestId === undefined ? {} : { requestId }),
    });
  }

  /** Lets the request in as its route says, and mints core's token for it. */
  private async admit(
    route: Route,
    request: PublicRequest,
    address: string | undefined,
  ): Promise<string> {
    switch (route.kind) {
      case 'staff-public': {
        if (address !== undefined) {
          await this.limits.count('public-address', addressKey(address));
        }
        return this.signer.serviceToken({
          audience: CORE_SERVICE,
          scopes: [ADMIN_GATEWAY_FORWARD_SCOPE],
        });
      }
      case 'staff': {
        const staff = await this.staffSessions.authenticate(
          accessTokenOf(request.headers),
        );
        await this.limits.count('staff', staff.staffId);
        return this.signer.staffToken({
          audience: CORE_SERVICE,
          staffId: staff.staffId,
          sessionId: staff.sessionId,
          permissions: staff.permissions,
        });
      }
    }
  }
}
