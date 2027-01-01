import type { ReactNode } from 'react';
import { Link, type LinkProps } from 'react-aria-components';

export interface TextLinkProps extends Omit<
  LinkProps,
  'className' | 'style' | 'children'
> {
  readonly children: ReactNode;
}

/**
 * A link in running text: "Forgot it?", "Create an account". With href it
 * goes there, through the app's router (ClientProvider); with onPress it
 * acts, as a button does.
 */
export function TextLink({ children, ...props }: TextLinkProps) {
  return (
    <Link
      {...props}
      className="cursor-pointer rounded-xs font-semibold text-brand-ink no-underline outline-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-focus-ring data-hovered:underline"
    >
      {children}
    </Link>
  );
}

/**
 * Where a code went, as core shows it: "+237•••••001". It reads left to
 * right in every language, and keeps its place in the sentence.
 */
export function Destination({ children }: { readonly children: string }) {
  return (
    <bdi dir="ltr" className="font-mono font-medium text-ink">
      {children}
    </bdi>
  );
}
