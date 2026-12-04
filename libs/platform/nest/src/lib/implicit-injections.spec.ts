import { createMemoryLogger, type Logger } from '@hk/platform/logger';
import { HealthRegistry, createMetrics } from '@hk/platform/observability';
import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { IdempotencyInterceptor } from './idempotent';
import { findImplicitInjections } from './implicit-injections';
import { LoggerModule } from './logger.module';
import { ObservabilityModule } from './observability.module';
import { IDEMPOTENCY, LOGGER } from './tokens';

const SETTING = Symbol('spec.setting');

@Injectable()
class ByToken {
  constructor(
    @Inject(LOGGER) readonly logger: Logger,
    @Inject(Reflector) readonly reflector: Reflector,
  ) {}
}

@Injectable()
class NoParameters {}

/** What the bundler would break: Nest has only the type to go by. */
@Injectable()
class ByType {
  constructor(readonly reflector: Reflector) {}
}

@Injectable()
class SecondByType {
  constructor(
    @Inject(LOGGER) readonly logger: Logger,
    readonly reflector: Reflector,
    @Inject(SETTING) readonly setting: string,
    readonly byToken: ByToken,
  ) {}
}

@Controller('by-type')
class ControllerByType {
  constructor(readonly byToken: ByToken) {}

  @Get()
  get(): string {
    return 'ok';
  }
}

@Injectable()
class GuardByType implements CanActivate {
  constructor(readonly reflector: Reflector) {}

  canActivate(): boolean {
    return true;
  }
}

@Injectable()
class InterceptorByType implements NestInterceptor {
  constructor(readonly reflector: Reflector) {}

  intercept(_context: never, next: { handle(): never }): never {
    return next.handle();
  }
}

@Module({})
class ModuleByType {
  constructor(readonly reflector: Reflector) {}
}

const implicitIn = async (
  metadata: Parameters<typeof Test.createTestingModule>[0],
) => {
  const moduleRef = await Test.createTestingModule({
    ...metadata,
    imports: [
      LoggerModule.register(createMemoryLogger().logger),
      ...(metadata.imports ?? []),
    ],
    providers: [
      { provide: SETTING, useValue: 'a value' },
      ...(metadata.providers ?? []),
    ],
  }).compile();
  try {
    return findImplicitInjections(moduleRef);
  } finally {
    await moduleRef.close();
  }
};

describe('findImplicitInjections', () => {
  it('finds nothing where every parameter names its token', async () => {
    expect(await implicitIn({ providers: [ByToken, NoParameters] })).toEqual(
      [],
    );
  });

  it('finds nothing in a value or a factory: they are not built from a type', async () => {
    expect(
      await implicitIn({
        providers: [
          { provide: 'a value', useValue: new ByType(new Reflector()) },
          {
            provide: 'a factory',
            useFactory: (reflector: Reflector) => new ByType(reflector),
            inject: [Reflector],
          },
        ],
      }),
    ).toEqual([]);
  });

  it('finds a parameter that has only its type', async () => {
    expect(await implicitIn({ providers: [ByToken, ByType] })).toEqual([
      { class: 'ByType', parameter: 0 },
    ]);
  });

  it('says which parameters, among ones that are fine', async () => {
    expect(await implicitIn({ providers: [ByToken, SecondByType] })).toEqual([
      { class: 'SecondByType', parameter: 1 },
      { class: 'SecondByType', parameter: 3 },
    ]);
  });

  it('looks at a provider given under another token', async () => {
    expect(
      await implicitIn({
        providers: [{ provide: 'renamed', useClass: ByType }],
      }),
    ).toEqual([{ class: 'ByType', parameter: 0 }]);
  });

  it('looks at controllers', async () => {
    expect(
      await implicitIn({
        providers: [ByToken],
        controllers: [ControllerByType],
      }),
    ).toEqual([{ class: 'ControllerByType', parameter: 0 }]);
  });

  it('looks at a guard and an interceptor installed for the whole app', async () => {
    expect(
      await implicitIn({
        providers: [
          { provide: APP_GUARD, useClass: GuardByType },
          { provide: APP_INTERCEPTOR, useClass: InterceptorByType },
        ],
      }),
    ).toEqual([
      { class: 'GuardByType', parameter: 0 },
      { class: 'InterceptorByType', parameter: 0 },
    ]);
  });

  it('looks at a guard and an interceptor put on one controller only', async () => {
    @Controller('guarded')
    @UseGuards(GuardByType)
    @UseInterceptors(InterceptorByType)
    class Guarded {
      @Get()
      get(): string {
        return 'ok';
      }
    }

    expect(await implicitIn({ controllers: [Guarded] })).toEqual([
      { class: 'GuardByType', parameter: 0 },
      { class: 'InterceptorByType', parameter: 0 },
    ]);
  });

  it('looks at modules, and into the modules they import', async () => {
    @Module({ providers: [ByType] })
    class Inner {}

    expect(await implicitIn({ imports: [Inner, ModuleByType] })).toEqual([
      { class: 'ByType', parameter: 0 },
      { class: 'ModuleByType', parameter: 0 },
    ]);
  });

  it('reports a class once, though several modules have it', async () => {
    @Module({ providers: [ByType] })
    class First {}
    @Module({ providers: [ByType] })
    class Second {}

    expect(await implicitIn({ imports: [First, Second] })).toEqual([
      { class: 'ByType', parameter: 0 },
    ]);
  });

  it('finds nothing in what this lib gives a server', async () => {
    // The pieces of @hk/platform/nest themselves must pass their own check.
    expect(
      await implicitIn({
        imports: [
          ObservabilityModule.register({
            health: new HealthRegistry(),
            metrics: createMetrics({ service: 'spec', processMetrics: false }),
          }),
        ],
        providers: [
          { provide: IDEMPOTENCY, useValue: {} },
          { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        ],
      }),
    ).toEqual([]);
  });
});
