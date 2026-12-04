import {
  LoggerModule,
  ObservabilityModule,
  type ControllerClass,
} from '@hk/platform/nest';
import { Module, type DynamicModule } from '@nestjs/common';
import type { GatewayParts } from './gateway-parts';
import { ROUTES } from './tokens';

/**
 * Every controller of the gateway. None yet: what it does with a request
 * (who is asking, may it go through, where it goes) comes next.
 */
export const GATEWAY_CONTROLLERS: ControllerClass[] = [];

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
      providers: [{ provide: ROUTES, useValue: parts.routes }],
      exports: [ROUTES],
    };
  }
}
