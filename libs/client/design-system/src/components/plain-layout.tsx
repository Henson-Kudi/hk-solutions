import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { Brand } from './auth-layout';

export interface PlainLayoutProps {
  /** The page's heading: "Choose a business". */
  readonly title: string;
  readonly description?: ReactNode;
  /** The top bar's end: the account menu. */
  readonly topBarEnd?: ReactNode;
  /** Left out for a page that is only its heading, as a wait. */
  readonly children?: ReactNode;
}

/**
 * A signed-in page outside any business: HK's bar across the top, one
 * column under it. Choosing a business, a wait, a page that is not there.
 */
export function PlainLayout({
  title,
  description,
  topBarEnd,
  children,
}: PlainLayoutProps) {
  const intl = useIntl();
  return (
    <div className="flex min-h-screen flex-col bg-surface-page font-sans text-body text-ink">
      <header className="flex h-[var(--topbar-height)] items-center justify-between gap-4 border-b border-border bg-surface px-4 lg:px-8">
        <Brand name={intl.formatMessage({ id: 'ds.auth.brand' })} />
        {topBarEnd !== undefined && (
          <div className="flex items-center gap-3">{topBarEnd}</div>
        )}
      </header>
      <main className="flex flex-1 justify-center px-5 py-10 lg:py-14">
        <div className="flex w-full max-w-[560px] flex-col gap-6">
          <div>
            <h1 className="m-0 text-h1">{title}</h1>
            {description !== undefined && (
              <p className="m-0 mt-1.5 text-ink-muted">{description}</p>
            )}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
