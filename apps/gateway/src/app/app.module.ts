import {
  LoggerModule,
  ObservabilityModule,
  type ControllerClass,
} from '@hk/platform/nest';
import { Module, type DynamicModule } from '@nestjs/common';
import { ForwardController } from '../forward/forward.controller';
import type { GatewayParts } from './gateway-parts';
import {
  ADMISSIONS,
  FORWARDER,
  LIMITS,
  ROUTES,
  SERVICE_URLS,
  SHUTDOWN,
  SIGNER,
  TRUSTED_PROXY_HOPS,
} from './tokens';

/** Every controller of the gateway: the one that lets a request through. */
export const GATEWAY_CONTROLLERS: ControllerClass[] = [ForwardController];

/**
 * The frame of the gateway. Unlike a service behind it, it has no guard
 * for internal tokens: it is what the outside world reaches, and people
 * come to it with their own session.
 *
 * Only `/v1` is meant for the outside. `/health` and `/metrics` are on the
 * same port, so the load balancer in front must forward `/v1` and nothing
 * else (ADR 0069).
 */
@Module({})
export class GatewayAppModule {
  static register(parts: GatewayParts): DynamicModule {
    return {
      module: GatewayAppModule,
      imports: [
        LoggerModule.register(parts.logger),
        ObservabilityModule.register({
          health: parts.health,
          metrics: parts.metrics,
        }),
      ],
      controllers: GATEWAY_CONTROLLERS as never[],
      providers: [
        { provide: ROUTES, useValue: parts.routes },
        { provide: ADMISSIONS, useValue: parts.admissions },
        { provide: SIGNER, useValue: parts.signer },
        { provide: SERVICE_URLS, useValue: parts.serviceUrls },
        { provide: FORWARDER, useValue: parts.forwarder },
        { provide: LIMITS, useValue: parts.limits },
        { provide: TRUSTED_PROXY_HOPS, useValue: parts.trustedProxyHops },
        {
          provide: SHUTDOWN,
          useValue: { onApplicationShutdown: () => parts.close() },
        },
      ],
      exports: [ROUTES],
    };
  }
}
