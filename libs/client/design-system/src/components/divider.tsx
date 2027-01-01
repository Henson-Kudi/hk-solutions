import type { ReactNode } from 'react';

/** A rule between two groups, with a word in it: "or". */
export function Divider({ children }: { readonly children?: ReactNode }) {
  if (children === undefined)
    return <hr className="m-0 h-px border-0 bg-border" />;
  return (
    <div className="flex items-center gap-3 text-caption text-ink-subtle before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      {children}
    </div>
  );
}
