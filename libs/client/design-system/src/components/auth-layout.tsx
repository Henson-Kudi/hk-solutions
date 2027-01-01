import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';

export interface AuthLayoutProps {
  /** The panel's line: "Welcome back." */
  readonly panelTitle: string;
  readonly panelText?: string;
  /** At the foot of the panel: a note, or the steps of a sign-up. */
  readonly panelFoot?: ReactNode;
  /** The screen's heading: "Sign in". */
  readonly title: string;
  /** Under the heading: where a code went, what to do. */
  readonly description?: ReactNode;
  /** Above the heading: a way back, as "Change number". */
  readonly back?: ReactNode;
  readonly children: ReactNode;
}

/**
 * The page of signing up and in (ADR 0129): the brand's navy panel beside
 * the form on a wide screen, the form alone under the brand on a narrow
 * one.
 *
 * The panel is navy in both themes, so it takes the light theme's inverse
 * inks: white, and the grey that reads on navy.
 */
export function AuthLayout({
  panelTitle,
  panelText,
  panelFoot,
  title,
  description,
  back,
  children,
}: AuthLayoutProps) {
  const intl = useIntl();
  const brand = intl.formatMessage({ id: 'ds.auth.brand' });
  return (
    <div className="flex min-h-screen bg-surface-page font-sans text-body text-ink">
      <aside
        data-theme="light"
        className="hidden flex-[1_1_400px] flex-col gap-10 bg-navy-900 p-12 text-ink-inverse lg:flex"
      >
        <Brand name={brand} inverse />
        <div className="mt-auto flex max-w-[440px] flex-col gap-4">
          <p className="m-0 text-display">{panelTitle}</p>
          {panelText !== undefined && (
            <p className="m-0 text-body-lg text-ink-inverse-muted">
              {panelText}
            </p>
          )}
        </div>
        {panelFoot !== undefined && (
          <div className="text-caption text-ink-inverse-muted">{panelFoot}</div>
        )}
      </aside>
      <main className="flex min-w-0 flex-[999_1_560px] items-start justify-center px-5 py-8 lg:px-6 lg:py-16">
        <div className="flex w-full max-w-[400px] flex-col gap-5">
          <div className="lg:hidden">
            <Brand name={brand} />
          </div>
          {back !== undefined && (
            <div className="-ms-2.5 self-start">{back}</div>
          )}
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

/** HK's mark and name; the navy panel's version when `inverse`. */
export function Brand({
  name,
  inverse = false,
}: {
  readonly name: string;
  readonly inverse?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5 text-h3">
      <span
        aria-hidden="true"
        className={
          inverse
            ? 'grid size-7 place-items-center rounded-sm bg-sky-300 text-caption font-bold text-navy-900'
            : 'grid size-7 place-items-center rounded-sm bg-brand text-caption font-bold text-on-brand'
        }
      >
        HK
      </span>
      {name}
    </div>
  );
}
