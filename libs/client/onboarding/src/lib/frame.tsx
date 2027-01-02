import { OnboardingLayout } from '@hk/client/design-system';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';

/** The steps of setting a business up, in order (row 4.3). */
export const ONBOARDING_STEPS = [
  'company',
  'role',
  'start',
  'money',
  'starting',
  'setup',
  'products',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingFrameProps {
  readonly step: OnboardingStep;
  readonly title: string;
  readonly description?: ReactNode;
  /** The account menu. */
  readonly topEnd?: ReactNode;
  /**
   * "existing" for a business moving from earlier records: its fifth step
   * is its opening balances, not its starting money.
   */
  readonly startingPoint?: 'new' | 'existing';
  readonly children: ReactNode;
}

/** OnboardingLayout with the steps' names and the note, in the person's words. */
export function OnboardingFrame({
  step,
  title,
  description,
  topEnd,
  startingPoint,
  children,
}: OnboardingFrameProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <OnboardingLayout
      stepsLabel={t('onboarding.steps')}
      steps={ONBOARDING_STEPS.map((each) =>
        t(
          each === 'starting' && startingPoint === 'existing'
            ? 'onboarding.step.opening'
            : `onboarding.step.${each}`,
        ),
      )}
      current={ONBOARDING_STEPS.indexOf(step)}
      note={t('onboarding.note')}
      title={title}
      description={description}
      topEnd={topEnd}
    >
      {children}
    </OnboardingLayout>
  );
}
