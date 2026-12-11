import {
  CORE_ME_ROUTES,
  stepUpGranted,
  stepUpStarted,
  type StepUpStarted,
} from '@hk/contracts/core-api';
import type { FakePasskeyDevice } from '@hk/core/identity/application';
import request from 'supertest';
import type { TestServer } from './test-server';

/**
 * A step-up over HTTP, for a test (ADR 0086): starts it for the request the
 * test is about to send, and proves it with what core asks for.
 */
export interface StepUpFor {
  action: string;
  /** The request's path parameters, query and body, as it will be sent. */
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey: string;
  businessId?: string;
  /** The person's password, for a person who has one and no passkey. */
  password?: string;
  /** The person's passkey, once they have one: core then asks for it. */
  device?: FakePasskeyDevice;
  /**
   * A code from the person's authenticator app, or a backup code, once it
   * is on and they have no passkey: core then asks for it (ADR 0087).
   */
  authenticatorCode?: string;
}

/** The last six-digit code texted by the test server. */
export const lastCodeOf = (server: TestServer): string =>
  /\b(\d{6})\b/.exec(server.sms.last()?.text ?? '')?.[1] ?? '';

/** The proof core asked for. */
export const proofFor = (
  server: TestServer,
  started: StepUpStarted,
  input: Pick<StepUpFor, 'password' | 'device' | 'authenticatorCode'>,
): object => {
  switch (started.factor) {
    case 'passkey':
      if (!input.device) throw new Error('core asked for a passkey');
      return {
        factor: 'passkey',
        response: input.device.authenticate(started.passkey ?? {}),
      };
    case 'authenticator':
      if (!input.authenticatorCode) {
        throw new Error('core asked for a code from the authenticator');
      }
      return { factor: 'authenticator', code: input.authenticatorCode };
    case 'password_and_code':
      if (!input.password) throw new Error('core asked for a password');
      return {
        factor: 'password_and_code',
        password: input.password,
        code: lastCodeOf(server),
      };
    case 'code':
      return { factor: 'code', code: lastCodeOf(server) };
  }
};

export const startStepUp = async (
  server: TestServer,
  authorization: string,
  input: StepUpFor,
): Promise<StepUpStarted> => {
  const answer = await request(server.app.getHttpServer())
    .post(CORE_ME_ROUTES.stepUp)
    .set('Authorization', authorization)
    .send({
      action: input.action,
      ...(input.businessId === undefined
        ? {}
        : { businessId: input.businessId }),
      idempotencyKey: input.idempotencyKey,
      request: {
        params: input.params ?? {},
        query: input.query ?? {},
        ...(input.body === undefined ? {} : { body: input.body }),
      },
    });
  if (answer.status !== 201) {
    throw new Error(
      `step-up refused: ${answer.status} ${JSON.stringify(answer.body)}`,
    );
  }
  return stepUpStarted.parse(answer.body);
};

/** Starts and proves a step-up; resolves with the token for the action. */
export const stepUpToken = async (
  server: TestServer,
  authorization: string,
  input: StepUpFor,
): Promise<string> => {
  const started = await startStepUp(server, authorization, input);
  const answer = await request(server.app.getHttpServer())
    .post(CORE_ME_ROUTES.verifyStepUp.replace(':stepUpId', started.stepUpId))
    .set('Authorization', authorization)
    .send(proofFor(server, started, input));
  if (answer.status !== 200) {
    throw new Error(
      `step-up not proved: ${answer.status} ${JSON.stringify(answer.body)}`,
    );
  }
  return stepUpGranted.parse(answer.body).token;
};
