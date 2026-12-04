import type { INestApplicationContext } from '@nestjs/common';
import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { ModuleRef, ModulesContainer } from '@nestjs/core';

/**
 * Finding what Nest would have to inject by guessing from a type.
 *
 * Nest can work out a constructor parameter from its TypeScript type:
 *
 *   constructor(private readonly reflector: Reflector) {}
 *
 * That only works when the compiler writes the types into the built code,
 * and the bundler our servers are built with does not (ADR 0063, ADR 0065).
 * Nest then does not refuse to start: it leaves the parameter undefined,
 * and the first request that uses it fails.
 *
 * So every constructor parameter Nest fills in names its token:
 *
 *   constructor(@Inject(Reflector) private readonly reflector: Reflector) {}
 *
 * Each server has a test that asserts findImplicitInjections(app) is empty.
 */
export interface ImplicitInjection {
  /** The class Nest makes. */
  class: string;
  /** The position of the constructor parameter, from 0. */
  parameter: number;
}

interface InjectDeclaration {
  index: number;
}

// A class as Nest holds it.
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
type Metatype = Function;

const implicitIn = (metatype: Metatype): ImplicitInjection[] => {
  const declared = new Set(
    (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, metatype) as
        InjectDeclaration[] | undefined) ?? []
    ).map((declaration) => declaration.index),
  );
  const found: ImplicitInjection[] = [];
  // `length` is the number of constructor parameters.
  for (let parameter = 0; parameter < metatype.length; parameter += 1) {
    if (!declared.has(parameter)) {
      found.push({ class: metatype.name, parameter });
    }
  }
  return found;
};

/**
 * Every constructor parameter of a class this application has Nest make
 * (controllers, providers, guards, interceptors, modules) that carries no
 * `@Inject(token)`. An empty result means the application works the same
 * whether or not the build writes types.
 */
export const findImplicitInjections = (
  app: INestApplicationContext,
): ImplicitInjection[] => {
  const seen = new Set<Metatype>();
  const found: ImplicitInjection[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    const wrappers = [
      ...module.providers.values(),
      ...module.controllers.values(),
      ...module.injectables.values(),
    ];
    for (const wrapper of wrappers) {
      const metatype = wrapper.metatype as Metatype | null | undefined;
      // A value has no class. A factory lists what it takes in `inject`.
      if (typeof metatype !== 'function' || wrapper.inject != null) {
        continue;
      }
      // Each module gets a ModuleRef class of its own, which Nest builds by
      // hand. It is told by its name: it does not extend the ModuleRef that
      // can be imported.
      if (metatype.name === ModuleRef.name || seen.has(metatype)) {
        continue;
      }
      seen.add(metatype);
      found.push(...implicitIn(metatype));
    }
  }
  return found.sort(
    (a, b) => a.class.localeCompare(b.class) || a.parameter - b.parameter,
  );
};
