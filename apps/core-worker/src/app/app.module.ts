import {
  HealthController,
  LoggerModule,
  MetricsController,
  ObservabilityModule,
  type ControllerClass,
} from '@hk/platform/nest';
import { Module, type DynamicModule } from '@nestjs/common';
import { WORK } from './tokens';
import type { WorkerParts } from './worker-parts';

/**
 * Every controller the worker serves: its health and its metrics, and
 * nothing else. It answers no request of anyone, so it has no guard for
 * internal tokens. A test checks that Nest serves these two and no other,
 * so a route cannot be added without that being changed.
 */
export const WORKER_CONTROLLERS: readonly ControllerClass[] = [
  HealthController,
  MetricsController,
];

/**
 * The frame of the worker (ADR 0072). Nest is here for what every server
 * shares (ADR 0065): the log, health and metrics, and a clean stop. The
 * work itself is plain code, started once the app is up and stopped first
 * when it is told to stop.
 */
@Module({})
export class WorkerAppModule {
  static register(parts: WorkerParts): DynamicModule {
    return {
      module: WorkerAppModule,
      imports: [
        LoggerModule.register(parts.logger),
        ObservabilityModule.register({
          health: parts.health,
          metrics: parts.metrics,
        }),
      ],
      providers: [
        {
          provide: WORK,
          useValue: {
            onApplicationBootstrap: () => parts.start(),
            onApplicationShutdown: () => parts.close(),
          },
        },
      ],
    };
  }
}
