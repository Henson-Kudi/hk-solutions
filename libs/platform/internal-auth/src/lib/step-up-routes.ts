import 'reflect-metadata';
import {
  IDEMPOTENCY_EXEMPT_METADATA,
  IDEMPOTENT_METADATA,
  type ControllerClass,
} from '@hk/platform/nest';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { REQUIRED_STEP_UP_METADATA } from './nest';
import type { StepUpAction } from './step-up';

/** A route of a service that needs a step-up, as its controllers declare it. */
export interface StepUpRoute {
  action: string;
  method: string;
  route: string;
  /** Controller and method, for the message: "MeController.removePasskey". */
  handler: string;
  idempotent: boolean;
}

const pathsOf = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? String(value[0])
      : '';

const joinPath = (...parts: string[]): string =>
  `/${parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter((part) => part !== '')
    .join('/')}`;

/** Every handler of these controllers marked @RequireStepUp. */
export const stepUpRoutesOf = (
  controllers: readonly ControllerClass[],
): StepUpRoute[] => {
  const routes: StepUpRoute[] = [];
  for (const controller of controllers) {
    const base = pathsOf(Reflect.getMetadata(PATH_METADATA, controller));
    const prototype = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const handler = prototype[name];
      if (name === 'constructor' || typeof handler !== 'function') continue;
      const action: unknown = Reflect.getMetadata(
        REQUIRED_STEP_UP_METADATA,
        handler,
      );
      if (typeof action !== 'string') continue;
      const method: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
      routes.push({
        action,
        method: typeof method === 'number' ? RequestMethod[method] : '',
        route: joinPath(
          base,
          pathsOf(Reflect.getMetadata(PATH_METADATA, handler)),
        ),
        handler: `${controller.name}.${name}`,
        idempotent:
          Reflect.getMetadata(IDEMPOTENT_METADATA, handler) === true &&
          Reflect.getMetadata(IDEMPOTENCY_EXEMPT_METADATA, handler) ===
            undefined,
      });
    }
  }
  return routes;
};

/**
 * Stops a service from starting when its step-up routes and the registered
 * actions disagree (ADR 0086). A typo in an action's name is a failed start,
 * not a route that is never checked.
 *
 * - every route marked @RequireStepUp names an action registered for this
 *   service, with the same method and route;
 * - every such route is @Idempotent, which is what makes a token single-use;
 * - every action registered for this service has its route.
 */
export const checkStepUpRoutes = (input: {
  service: string;
  controllers: readonly ControllerClass[];
  actions: readonly StepUpAction[];
}): void => {
  const routes = stepUpRoutesOf(input.controllers);
  const registered = input.actions.filter(
    (action) => action.service === input.service,
  );
  const problems: string[] = [];
  for (const route of routes) {
    const action = registered.find((entry) => entry.action === route.action);
    if (!action) {
      problems.push(
        `${route.handler} needs "${route.action}", which is not registered for ${input.service}`,
      );
    } else if (action.method !== route.method || action.route !== route.route) {
      problems.push(
        `${route.handler} is ${route.method} ${route.route}, but "${route.action}" is registered as ${action.method} ${action.route}`,
      );
    }
    if (!route.idempotent) {
      problems.push(
        `${route.handler} needs a step-up and must be @Idempotent: its key makes the token single-use`,
      );
    }
  }
  for (const action of registered) {
    if (!routes.some((route) => route.action === action.action)) {
      problems.push(`"${action.action}" is registered, and no route needs it`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `Step-up routes do not match (ADR 0086):\n- ${problems.join('\n- ')}`,
    );
  }
};
