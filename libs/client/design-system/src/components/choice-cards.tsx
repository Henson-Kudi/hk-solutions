import type { ReactNode } from 'react';
import { Label, Radio, RadioGroup } from 'react-aria-components';
import { cx } from '../lib/cx';

export interface ChoiceCard {
  readonly id: string;
  readonly title: string;
  /** A line on what choosing it means. */
  readonly description?: string;
  readonly icon?: ReactNode;
  /** A short mark beside the title: "Recommended". */
  readonly badge?: ReactNode;
  readonly isDisabled?: boolean;
}

export interface ChoiceCardsProps {
  /** The question: "How do you want to sign in?". */
  readonly label: string;
  /** Shown as the heading, or only read to screen readers. */
  readonly labelVisible?: boolean;
  readonly options: readonly ChoiceCard[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}

/**
 * One of two to five choices that each need a line to explain: a way to
 * secure an account, what a home page is for. The arrow keys move between
 * them, as in any radio group.
 */
export function ChoiceCards({
  label,
  labelVisible = false,
  options,
  selectedId,
  onSelect,
}: ChoiceCardsProps) {
  return (
    <RadioGroup
      value={selectedId}
      onChange={onSelect}
      className="flex flex-col gap-2.5"
    >
      <Label className={labelVisible ? 'text-h3 text-ink' : 'sr-only'}>
        {label}
      </Label>
      {options.map((option) => (
        <Radio
          key={option.id}
          value={option.id}
          isDisabled={option.isDisabled}
          className={cx(
            'group flex cursor-default items-start gap-3 rounded-md border border-border bg-surface p-4 outline-none',
            'transition-colors duration-(--duration-fast) ease-standard',
            'data-hovered:border-border-strong',
            'data-selected:border-brand data-selected:bg-brand-subtle',
            'data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus-ring',
            'data-disabled:cursor-not-allowed data-disabled:opacity-45',
          )}
        >
          {option.icon !== undefined && (
            <span
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-sm bg-surface-sunken text-ink-muted group-data-selected:bg-surface group-data-selected:text-brand-ink [&_svg]:size-5"
            >
              {option.icon}
            </span>
          )}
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
          </span>
          <span
            aria-hidden="true"
            className="mt-1 grid size-[18px] shrink-0 place-items-center rounded-full border border-border-strong bg-surface group-data-selected:border-brand"
          >
            <span className="size-2.5 rounded-full bg-brand opacity-0 group-data-selected:opacity-100" />
          </span>
        </Radio>
      ))}
    </RadioGroup>
  );
}
