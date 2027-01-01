import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { cx } from '../lib/cx';
import { Brand } from './auth-layout';
import { CheckIcon } from './icons';
import { Steps } from './steps';

export interface OnboardingLayoutProps {
  /** What the steps are of, for screen readers: "Setting up your business". */
  readonly stepsLabel: string;
  /** Each step's name, in order. */
  readonly steps: readonly string[];
  /** The step the person is on, counted from 0. */
  readonly current: number;
  /** At the foot of the rail: how long it takes, what skipping means. */
  readonly note?: string;
  /** The step's question: "Tell us about your business". */
  readonly title: string;
  readonly description?: ReactNode;
  /** The top end of the page: the account menu. */
  readonly topEnd?: ReactNode;
  readonly children: ReactNode;
}

/**
 * A business being set up, a step at a time (row 4.3): the brand's navy
 * rail with every step and where the person is, beside one question. On
 * a narrow screen the rail gives way to a bar of the steps.
 *
 * The rail is navy in both themes, so it takes the light theme's inverse
 * inks, as the sign-in panel does.
 */
export function OnboardingLayout({
  stepsLabel,
  steps,
  current,
  note,
  title,
  description,
  topEnd,
  children,
}: OnboardingLayoutProps) {
  const intl = useIntl();
  const brand = intl.formatMessage({ id: 'ds.auth.brand' });
  return (
    <div className="flex min-h-screen bg-surface-page font-sans text-body text-ink">
      <aside
        data-theme="light"
        className="hidden w-[300px] shrink-0 flex-col gap-10 bg-navy-900 px-8 py-10 text-ink-inverse lg:flex"
      >
        <Brand name={brand} inverse />
        <ol aria-label={stepsLabel} className="m-0 flex list-none flex-col p-0">
          {steps.map((name, index) => {
            const done = index < current;
            const here = index === current;
            return (
              <li
                key={name}
                aria-current={here ? 'step' : undefined}
                className="relative flex items-center gap-3 py-2.5"
              >
                {index < steps.length - 1 && (
                  <span
                    aria-hidden="true"
                    className={cx(
                      'absolute start-[11px] top-[34px] h-[calc(100%-24px)] w-px',
                      done ? 'bg-sky-300' : 'bg-ink-inverse/20',
                    )}
                  />
                )}
                <span
                  aria-hidden="true"
                  className={cx(
                    'grid size-6 shrink-0 place-items-center rounded-full border text-caption font-semibold [&_svg]:size-3.5',
                    done && 'border-sky-300 bg-sky-300 text-navy-900',
                    here && 'border-sky-300 text-sky-300',
                    !done &&
                      !here &&
                      'border-ink-inverse/30 text-ink-inverse-muted',
                  )}
                >
                  {done ? <CheckIcon /> : index + 1}
                </span>
                <span
                  className={cx(
                    'text-body',
                    here
                      ? 'font-semibold text-ink-inverse'
                      : 'text-ink-inverse-muted',
                  )}
                >
                  {name}
                  {done && (
                    <span className="sr-only">
                      {', '}
                      {intl.formatMessage({ id: 'ds.steps.done' })}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
        {note !== undefined && (
          <p className="m-0 mt-auto text-caption text-ink-inverse-muted">
            {note}
          </p>
        )}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-[var(--topbar-height)] items-center justify-between gap-4 px-5 lg:justify-end lg:px-8">
          <div className="lg:hidden">
            <Brand name={brand} />
          </div>
          {topEnd !== undefined && (
            <div className="flex items-center gap-3">{topEnd}</div>
          )}
        </div>
        <div className="flex flex-1 justify-center px-5 pt-4 pb-12 lg:pt-8">
          <div className="flex w-full max-w-[560px] flex-col gap-6">
            <div className="lg:hidden">
              <Steps label={stepsLabel} steps={steps} current={current} />
            </div>
            <div>
              <p className="m-0 mb-1.5 text-label text-ink-muted">
                {intl.formatMessage(
                  { id: 'ds.onboarding.stepOf' },
                  { current: current + 1, total: steps.length },
                )}
              </p>
              <h1 className="m-0 text-h1">{title}</h1>
              {description !== undefined && (
                <p className="m-0 mt-1.5 text-ink-muted">{description}</p>
              )}
            </div>
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}
