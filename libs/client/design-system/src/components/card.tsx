import { useId, type ReactNode } from 'react';

export interface CardProps {
  /** Names the card, and the region screen readers list. */
  readonly title: string;
  readonly description?: string;
  /** An action of the card's own, as "View all". */
  readonly actions?: ReactNode;
  /** 2 on a page, 3 inside a section that already has an h2. */
  readonly headingLevel?: 2 | 3;
  readonly children: ReactNode;
}

/** A titled section of a page: a report, a setting group, a list. */
export function Card({
  title,
  description,
  actions,
  headingLevel = 2,
  children,
}: CardProps) {
  const id = useId();
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 rounded-md border border-border bg-surface p-5 shadow-1"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Heading id={id} className="m-0 text-h2 text-ink">
            {title}
          </Heading>
          {description !== undefined && (
            <p className="mt-0.5 mb-0 text-caption text-ink-muted">
              {description}
            </p>
          )}
        </div>
        {actions !== undefined && <div className="shrink-0">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
