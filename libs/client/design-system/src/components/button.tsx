import type { ReactNode } from 'react';
import {
  Button as AriaButton,
  type ButtonProps as AriaButtonProps,
} from 'react-aria-components';
import { cx } from '../lib/cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Omit<
  AriaButtonProps,
  'className' | 'style' | 'children'
> {
  /** primary: the one main action of a screen; ghost: a quiet one. */
  readonly variant?: ButtonVariant;
  /** lg is the touch size (44px): till, phone, onboarding. */
  readonly size?: ButtonSize;
  /** Takes the whole width of its container. */
  readonly block?: boolean;
  /** An icon alone: give the button an aria-label. */
  readonly iconOnly?: boolean;
  readonly children: ReactNode;
}

// Each variant sets its own border colour: two border colours on one
// element would leave the winner to the stylesheet's order.
const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-brand text-on-brand data-hovered:bg-brand-hover data-pressed:bg-brand-hover',
  secondary:
    'border-border-control bg-surface text-ink data-hovered:bg-surface-sunken data-pressed:bg-surface-sunken',
  ghost:
    'border-transparent bg-transparent text-brand-ink data-hovered:bg-brand-subtle data-pressed:bg-brand-subtle',
  danger:
    'border-transparent bg-danger text-on-danger data-hovered:brightness-95',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-label',
  md: 'h-9 px-3.5 text-body',
  lg: 'h-11 px-5 text-h3',
};
const ICON_ONLY: Record<ButtonSize, string> = {
  sm: 'w-8 px-0',
  md: 'w-9 px-0',
  lg: 'w-11 px-0',
};

/**
 * Every button of the product. isPending shows a spinner and keeps the
 * button's size and name; React Aria tells screen readers it is busy.
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  block = false,
  iconOnly = false,
  children,
  ...props
}: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={cx(
        'relative inline-flex cursor-default items-center justify-center gap-2 rounded-sm border font-sans font-semibold whitespace-nowrap select-none',
        'transition-colors duration-(--duration-fast) ease-standard',
        'outline-none data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus-ring',
        'data-disabled:cursor-not-allowed data-disabled:opacity-45',
        '[&_svg]:size-4 [&_svg]:shrink-0',
        VARIANTS[variant],
        SIZES[size],
        iconOnly && ICON_ONLY[size],
        block && 'w-full',
      )}
    >
      {({ isPending }) => (
        <>
          <span
            className={cx(
              'inline-flex items-center gap-2',
              isPending && 'invisible',
            )}
          >
            {children}
          </span>
          {isPending && (
            <span
              aria-hidden="true"
              className="absolute size-4 animate-spin rounded-full border-2 border-current border-e-transparent"
            />
          )}
        </>
      )}
    </AriaButton>
  );
}
