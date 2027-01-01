import type { ReactNode } from 'react';
import { Checkbox as AriaCheckbox } from 'react-aria-components';
import { CheckIcon } from './icons';

export interface CheckboxProps {
  /** What ticking it says: "I have saved my backup codes". */
  readonly children: ReactNode;
  readonly isSelected: boolean;
  readonly onChange: (isSelected: boolean) => void;
  readonly isDisabled?: boolean;
}

/** A yes-or-no the person ticks themselves. The whole label can be pressed. */
export function Checkbox({
  children,
  isSelected,
  onChange,
  isDisabled,
}: CheckboxProps) {
  return (
    <AriaCheckbox
      isSelected={isSelected}
      onChange={onChange}
      isDisabled={isDisabled}
      className="group flex cursor-default items-start gap-2.5 text-body text-ink outline-none data-disabled:opacity-45"
    >
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-xs border border-border-strong bg-surface text-brand-ink transition-colors duration-(--duration-fast) group-data-focus-visible:outline-2 group-data-focus-visible:outline-offset-2 group-data-focus-visible:outline-focus-ring group-data-selected:border-brand group-data-selected:bg-brand group-data-selected:text-on-brand [&_svg]:size-3.5"
      >
        <CheckIcon className="invisible group-data-selected:visible" />
      </span>
      <span>{children}</span>
    </AriaCheckbox>
  );
}
