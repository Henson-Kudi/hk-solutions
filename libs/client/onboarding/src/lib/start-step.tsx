import {
  BookIcon,
  Button,
  ChartIcon,
  ChoiceCards,
} from '@hk/client/design-system';
import { useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { OnboardingFrame } from './frame';

/** Where a business starts from: nothing yet, or books kept elsewhere. */
export const STARTING_POINTS = ['new', 'existing'] as const;
export type StartingPoint = (typeof STARTING_POINTS)[number];

const ICONS: Record<StartingPoint, ReactNode> = {
  new: <ChartIcon />,
  existing: <BookIcon />,
};

export interface StartStepProps {
  /** What was chosen before, when the person comes back. */
  readonly initial?: StartingPoint | null;
  readonly onChoose: (point: StartingPoint) => void;
  readonly onBack?: () => void;
  readonly topEnd?: ReactNode;
}

/**
 * Step 3: a new business records the money its owners put in (ADR 0142);
 * one moving to HK types its opening balances (ADR 0058). Nothing is
 * stored: the choice only leads to the next steps.
 */
export function StartStep({
  initial = null,
  onChoose,
  onBack,
  topEnd,
}: StartStepProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [point, setPoint] = useState<StartingPoint | null>(initial);
  return (
    <OnboardingFrame
      step="start"
      title={t('onboarding.start.title')}
      description={t('onboarding.start.description')}
      topEnd={topEnd}
    >
      <ChoiceCards
        label={t('onboarding.start.title')}
        options={STARTING_POINTS.map((key) => ({
          id: key,
          title: t(`onboarding.start.${key}`),
          description: t(`onboarding.start.${key}.body`),
          icon: ICONS[key],
        }))}
        selectedId={point}
        onSelect={(id) => setPoint(id as StartingPoint)}
      />
      {point === 'existing' && (
        <p className="m-0 text-ink-muted">
          {t('onboarding.start.existing.note')}
        </p>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
        {onBack === undefined ? (
          <span />
        ) : (
          <Button variant="ghost" size="lg" onPress={onBack}>
            {t('onboarding.back')}
          </Button>
        )}
        <Button
          variant="primary"
          size="lg"
          isDisabled={point === null}
          onPress={() => {
            if (point !== null) onChoose(point);
          }}
        >
          {t('onboarding.continue')}
        </Button>
      </div>
    </OnboardingFrame>
  );
}
