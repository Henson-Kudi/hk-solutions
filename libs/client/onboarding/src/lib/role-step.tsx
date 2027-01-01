import {
  BookIcon,
  Button,
  ChartIcon,
  ChoiceCards,
  PeopleIcon,
  PersonIcon,
} from '@hk/client/design-system';
import { HOME_FOCUSES, type HomeFocusKey } from '@hk/contracts/core-api';
import { useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { OnboardingFrame } from './frame';

const ICONS: Record<HomeFocusKey, ReactNode> = {
  owner: <ChartIcon />,
  accountant: <BookIcon />,
  manager: <PeopleIcon />,
  other: <PersonIcon />,
};

export interface RoleStepProps {
  /** What was chosen before, when the person comes back. */
  readonly initial?: HomeFocusKey | null;
  /** Keeps the choice (ADR 0140); a rejection is shown on the step. */
  readonly onChoose: (focus: HomeFocusKey) => Promise<void>;
  readonly topEnd?: ReactNode;
}

/**
 * Step 2: what the person does in the business, so Home is arranged
 * around it (ADR 0140). Only Home changes: what they may do is their
 * role's, and the owner stays the owner whatever they pick.
 */
export function RoleStep({ initial = null, onChoose, topEnd }: RoleStepProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [focus, setFocus] = useState<HomeFocusKey | null>(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <OnboardingFrame
      step="role"
      title={t('onboarding.role.title')}
      description={t('onboarding.role.description')}
      topEnd={topEnd}
    >
      <ChoiceCards
        label={t('onboarding.role.title')}
        options={HOME_FOCUSES.map((key) => ({
          id: key,
          title: t(`onboarding.role.${key}`),
          description: t(`onboarding.role.${key}.body`),
          icon: ICONS[key],
        }))}
        selectedId={focus}
        onSelect={(id) => {
          setFocus(id as HomeFocusKey);
          setFailed(false);
        }}
      />
      {failed && (
        <p role="alert" className="m-0 text-danger">
          {t('onboarding.role.failed')}
        </p>
      )}
      <div className="flex justify-end border-t border-border pt-5">
        <Button
          variant="primary"
          size="lg"
          isDisabled={focus === null}
          isPending={busy}
          onPress={async () => {
            if (focus === null) return;
            setBusy(true);
            setFailed(false);
            try {
              await onChoose(focus);
            } catch {
              setFailed(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {t('onboarding.continue')}
        </Button>
      </div>
    </OnboardingFrame>
  );
}
