import {
  LoggerModule,
  ObservabilityModule,
  type ControllerClass,
} from '@hk/platform/nest';
import { Module, type DynamicModule } from '@nestjs/common';
import { ForwardController } from '../forward/forward.controller';
import type { AdminGatewayParts } from './admin-gateway-parts';
import {
  CORE_URL,
  FORWARDER,
  LIMITS,
  NETWORKS,
  ROUTES,
  SHUTDOWN,
  SIGNER,
  STAFF_SESSIONS,
  TRUSTED_PROXY_HOPS,
} from './tokens';

/** Every controller of the admin gateway: the one that lets a request through. */
export const ADMIN_GATEWAY_CONTROLLERS: ControllerClass[] = [ForwardController];

/**
 * The frame of the admin gateway (ADR 0121). As the merchant gateway, it
 * has no guard for internal tokens: HK's staff come to it with their own
 * session.
 *
 * Only `/v1` is meant for the outside. `/health` and `/metrics` are on the
 * same port, so whatever is in front must forward `/v1` and nothing else.
 */
@Module({})
export class AdminGatewayAppModule {
  static register(parts: AdminGatewayParts): DynamicModule {
    return {
      module: AdminGatewayAppModule,
      imports: [
        LoggerModule.register(parts.logger),
        ObservabilityModule.register({
          health: parts.health,
          metrics: parts.metrics,
        }),
      ],
      controllers: ADMIN_GATEWAY_CONTROLLERS as never[],
      providers: [
        { provide: ROUTES, useValue: parts.routes },
        { provide: STAFF_SESSIONS, useValue: parts.staffSessions },
        { provide: SIGNER, useValue: parts.signer },
        { provide: CORE_URL, useValue: parts.coreUrl },
        { provide: FORWARDER, useValue: parts.forwarder },
        { provide: LIMITS, useValue: parts.limits },
        { provide: NETWORKS, useValue: parts.networks },
        { provide: TRUSTED_PROXY_HOPS, useValue: parts.trustedProxyHops },
        {
          provide: SHUTDOWN,
          useValue: { onApplicationShutdown: () => parts.close() },
        },
      ],
    };
  }
}
