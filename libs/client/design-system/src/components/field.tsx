import type { ReactNode } from 'react';
import { FieldError, Label, Text } from 'react-aria-components';
import { AlertIcon } from './icons';

/** The parts every field shares: its label, its hint, its error. */
export function FieldLabel({
  children,
  isRequired,
}: {
  readonly children: ReactNode;
  readonly isRequired?: boolean;
}) {
  return (
    <Label className="text-label text-ink">
      {children}
      {isRequired && (
        <span aria-hidden="true" className="ms-0.5 text-danger">
          *
        </span>
      )}
    </Label>
  );
}

export function FieldHint({ children }: { readonly children?: ReactNode }) {
  if (children === undefined) return null;
  return (
    <Text slot="description" className="text-caption text-ink-subtle">
      {children}
    </Text>
  );
}

export function FieldProblem({ children }: { readonly children?: ReactNode }) {
  return (
    <FieldError className="flex items-center gap-1 text-caption text-danger [&_svg]:size-3.5">
      <AlertIcon />
      {children}
    </FieldError>
  );
}

/** The look of a text box, shared by every field that has one. */
export const INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-sm border border-border-control bg-surface px-3 font-sans text-body text-ink placeholder:text-ink-subtle ' +
  'outline-none data-hovered:border-ink-muted data-focused:border-focus-ring data-focused:outline-2 data-focused:outline-focus-ring ' +
  'data-invalid:border-danger data-disabled:opacity-45 read-only:bg-surface-sunken';
