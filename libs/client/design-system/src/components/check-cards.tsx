import type { ReactNode } from 'react';
import {
  Checkbox as AriaCheckbox,
  CheckboxGroup,
  Label,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import { CheckIcon } from './icons';

export interface CheckCard {
  readonly id: string;
  readonly title: string;
  /** A line on what ticking it gives. */
  readonly description?: string;
  /** A short mark beside the title: "Beta", "Always on". */
  readonly badge?: ReactNode;
  /** Why it is ticked or cannot be unticked: "Added for Point of sale". */
  readonly note?: string;
  /** Shown ticked, and cannot be unticked: what is always there. */
  readonly isLocked?: boolean;
  readonly isDisabled?: boolean;
}

export interface CheckCardsProps {
  /** The question: "Choose what you need". */
  readonly label: string;
  /** Shown as the heading, or only read to screen readers. */
  readonly labelVisible?: boolean;
  readonly options: readonly CheckCard[];
  /** The ones ticked. Locked ones count as ticked whether listed or not. */
  readonly selectedIds: readonly string[];
  /** Every id ticked after the change, locked ones left out. */
  readonly onChange: (selectedIds: string[]) => void;
  /** Two side by side on a wide screen, or one under the other. */
  readonly columns?: 1 | 2;
}

/**
 * Any number of choices that each need a line to explain: the products a
 * business switches on, the reports it wants. The counterpart of
 * ChoiceCards, where only one is chosen. Tab moves between them and the
 * space bar ticks one, as for any checkbox.
 */
export function CheckCards({
  label,
  labelVisible = false,
  options,
  selectedIds,
  onChange,
  columns = 2,
}: CheckCardsProps) {
  const locked = options.filter((option) => option.isLocked === true);
  const value = [
    ...new Set([...locked.map((option) => option.id), ...selectedIds]),
  ];
  return (
    <CheckboxGroup
      value={value}
      onChange={(next) =>
        onChange(next.filter((id) => !locked.some((each) => each.id === id)))
      }
      className="flex flex-col gap-2.5"
    >
      <Label className={labelVisible ? 'text-h3 text-ink' : 'sr-only'}>
        {label}
      </Label>
      <div className={cx('grid gap-2.5', columns === 2 && 'sm:grid-cols-2')}>
        {options.map((option) => (
          <AriaCheckbox
            key={option.id}
            value={option.id}
            isDisabled={option.isDisabled === true || option.isLocked === true}
            className={cx(
              'group flex cursor-default items-start gap-3 rounded-md border border-border bg-surface p-4 outline-none',
              'transition-colors duration-(--duration-fast) ease-standard',
              'data-hovered:border-border-strong',
              'data-selected:border-brand data-selected:bg-brand-subtle',
              'data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus-ring',
              option.isLocked === true
                ? 'data-disabled:cursor-default'
                : 'data-disabled:cursor-not-allowed data-disabled:opacity-45',
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-h3 text-ink">
                {option.title}
                {option.badge}
              </span>
              {option.description !== undefined && (
                <span className="mt-0.5 block text-body text-ink-muted">
                  {option.description}
                </span>
              )}
              {option.note !== undefined && (
                <span className="mt-1.5 block text-caption text-brand-ink">
                  {option.note}
                </span>
              )}
            </span>
            <span
              aria-hidden="true"
              className="mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-xs border border-border-strong bg-surface text-brand-ink group-data-selected:border-brand group-data-selected:bg-brand group-data-selected:text-on-brand [&_svg]:size-3.5"
            >
              <CheckIcon className="invisible group-data-selected:visible" />
            </span>
          </AriaCheckbox>
        ))}
      </div>
    </CheckboxGroup>
  );
}
