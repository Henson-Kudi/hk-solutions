import type { ReactNode } from 'react';

export interface PageHeaderProps {
  /** The page's one h1: what the person is looking at. */
  readonly title: string;
  readonly description?: string;
  /** The page's actions, the main one last (it lands at the end side). */
  readonly actions?: ReactNode;
}

/** The head of every page: its title, a line under it, its actions. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="m-0 text-h1 text-ink">{title}</h1>
        {description !== undefined && (
          <p className="mt-1 mb-0 text-body text-ink-muted">{description}</p>
        )}
      </div>
      {actions !== undefined && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
