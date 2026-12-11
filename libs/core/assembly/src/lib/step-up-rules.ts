import type { StepUpActionDefinition } from '@hk/contracts/core-api';
import type {
  StepUpActionRule,
  StepUpSummarizer,
} from '@hk/core/identity/application';

/**
 * The step-up rules core works by, made from the actions registered in the
 * contracts (ADR 0086) and the words that say what each will do. An action
 * with no words is a mistake caught here, when the service starts, not when
 * someone first tries it.
 */
export const stepUpRulesOf = (
  actions: readonly StepUpActionDefinition[],
  summaries: Readonly<Record<string, StepUpSummarizer>>,
): StepUpActionRule[] => {
  const unsaid = actions
    .map((definition) => definition.action)
    .filter((action) => summaries[action] === undefined);
  if (unsaid.length > 0) {
    throw new Error(
      `Step-up actions with no summary (ADR 0086): ${unsaid.join(', ')}`,
    );
  }
  return actions.map((definition) => ({
    action: definition.action,
    service: definition.service,
    method: definition.method,
    route: definition.route,
    scope: definition.scope,
    permission: definition.permission,
    summarize: summaries[definition.action] as StepUpSummarizer,
    accepts: (request) => {
      const { body } = definition.request;
      return (
        Object.keys(request.query).length === 0 &&
        definition.request.params.safeParse(request.params).success &&
        (body === null
          ? request.body === null
          : body.safeParse(request.body).success)
      );
    },
  }));
};
