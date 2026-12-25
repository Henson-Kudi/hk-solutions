import {
  NOT_PASSED_ON as NO_SERVICE_GETS,
  createForwarder as createEdgeForwarder,
  type Forwarder,
} from '@hk/platform/edge';
import { BRANCH_HEADER, BUSINESS_HEADER } from './request';

export type { Forwarder, Forwarding } from '@hk/platform/edge';

/**
 * What the client sent that the service is not given: what no service of
 * any gateway is given (`@hk/platform/edge`), and the business and the
 * branch it named. The token says where the request is, after core
 * checked. A service must not have a second place to read it from.
 */
export const NOT_PASSED_ON: readonly string[] = [
  BUSINESS_HEADER,
  BRANCH_HEADER,
  ...NO_SERVICE_GETS,
];

export interface ForwarderOptions {
  /** How long a service may stay silent before the gateway gives up on it. */
  timeoutMs: number;
}

export const createForwarder = (options: ForwarderOptions): Forwarder =>
  createEdgeForwarder({
    timeoutMs: options.timeoutMs,
    alsoNotPassedOn: [BUSINESS_HEADER, BRANCH_HEADER],
  });
