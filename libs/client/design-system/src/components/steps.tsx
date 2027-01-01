import { useIntl } from 'react-intl';
import { cx } from '../lib/cx';

export interface StepsProps {
  /** What the steps are of, for screen readers: "Signing up". */
  readonly label: string;
  /** Each step's name, in order. */
  readonly steps: readonly string[];
  /** The step the person is on, counted from 0. */
  readonly current: number;
}

/**
 * Where a person is in a short flow: a bar per step, filled up to the
 * current one, with its name under it. Read as a list, the current step
 * marked and the done ones said so.
 */
export function Steps({ label, steps, current }: StepsProps) {
  const intl = useIntl();
  return (
    <ol aria-label={label} className="m-0 flex list-none gap-2 p-0">
      {steps.map((name, index) => {
        const done = index < current;
        const here = index === current;
        return (
          <li
            key={name}
            aria-current={here ? 'step' : undefined}
            className="min-w-0 flex-1"
          >
            <span
              aria-hidden="true"
              className={cx(
                'mb-2 block h-1 rounded-full',
                done || here ? 'bg-brand' : 'bg-border',
              )}
            />
            <span
              className={cx(
                'block truncate text-caption font-medium',
                here ? 'text-ink' : 'text-ink-subtle',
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
  );
}
