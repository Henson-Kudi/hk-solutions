import type { ActionAuth, SecurityPort } from '@hk/client/data-client';
import type { StepUpStarted } from '@hk/contracts/core-api';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { PasskeyDevice } from '../passkey-device';
import { StepUpDialog } from './step-up-dialog';
import { withStepUp, type StepUpAction } from './with-step-up';

export interface UseStepUpOptions {
  readonly security: Pick<SecurityPort, 'startStepUp' | 'verifyStepUp'>;
  readonly passkeys?: PasskeyDevice;
  readonly newKey?: () => string;
}

export interface StepUp {
  /** Sends the action, asking the person to confirm when core needs it. */
  run<T>(
    action: StepUpAction,
    send: (auth: ActionAuth) => Promise<T>,
  ): Promise<T>;
  /** Render this where the screen is: the dialog, while it is open. */
  readonly dialog: ReactNode;
}

/**
 * withStepUp for a screen: the StepUpDialog opens when core asks for a
 * step-up, and closes when it is proved or closed.
 */
export function useStepUp({
  security,
  passkeys,
  newKey,
}: UseStepUpOptions): StepUp {
  const [started, setStarted] = useState<StepUpStarted | null>(null);
  const answer = useRef<((token: string | null) => void) | null>(null);

  const settle = useCallback((token: string | null) => {
    answer.current?.(token);
    answer.current = null;
    setStarted(null);
  }, []);

  const run = useCallback(
    <T,>(action: StepUpAction, send: (auth: ActionAuth) => Promise<T>) =>
      withStepUp(action, send, {
        security,
        ...(newKey === undefined ? {} : { newKey }),
        confirm: (next) =>
          new Promise<string | null>((resolve) => {
            answer.current = resolve;
            setStarted(next);
          }),
      }),
    [security, newKey],
  );

  const dialog =
    started === null ? null : (
      <StepUpDialog
        key={started.stepUpId}
        started={started}
        security={security}
        passkeys={passkeys}
        onGranted={(token) => settle(token)}
        onCancel={() => settle(null)}
      />
    );

  return { run, dialog };
}
