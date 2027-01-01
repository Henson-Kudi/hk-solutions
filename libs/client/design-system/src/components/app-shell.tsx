import { useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { Button } from './button';
import { MenuIcon } from './icons';
import { Sheet } from './sheet';

export interface AppShellProps {
  /** The SideNav: in the sidebar on wide screens, in a sheet on phones. */
  readonly navigation: ReactNode;
  /** The top bar's start, as the BusinessSwitcher. */
  readonly topBarStart?: ReactNode;
  /** After it, as the BranchSwitcher. */
  readonly topBarMiddle?: ReactNode;
  /** Its end, as the SyncStatus and the account menu. */
  readonly topBarEnd?: ReactNode;
  readonly children: ReactNode;
  /** The phone menu, when the app wants to open or close it itself. */
  readonly isNavigationOpen?: boolean;
  readonly onNavigationOpenChange?: (isOpen: boolean) => void;
  readonly defaultNavigationOpen?: boolean;
}

/**
 * The frame of every signed-in screen: sidebar, top bar, the page. Below
 * 1024px the sidebar becomes a menu button that opens it as a sheet. A
 * "Skip to content" link comes first for keyboard users.
 */
export function AppShell({
  navigation,
  topBarStart,
  topBarMiddle,
  topBarEnd,
  children,
  isNavigationOpen,
  onNavigationOpenChange,
  defaultNavigationOpen = false,
}: AppShellProps) {
  const intl = useIntl();
  const [ownOpen, setOwnOpen] = useState(defaultNavigationOpen);
  const open = isNavigationOpen ?? ownOpen;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onNavigationOpenChange?.(next);
  };
  return (
    <div className="grid min-h-screen grid-rows-[var(--topbar-height)_minmax(0,1fr)] bg-surface-page text-body text-ink lg:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-ink focus:shadow-2 focus:outline-2 focus:outline-focus-ring"
      >
        {intl.formatMessage({ id: 'ds.shell.skipToContent' })}
      </a>
      <aside className="hidden min-w-0 overflow-y-auto border-e border-border bg-surface lg:row-span-2 lg:block">
        {navigation}
      </aside>
      <header className="flex min-w-0 items-center gap-3 border-b border-border bg-surface px-3 lg:px-5">
        <span className="lg:hidden">
          <Button
            variant="ghost"
            iconOnly
            aria-label={intl.formatMessage({ id: 'ds.shell.openNavigation' })}
            onPress={() => setOpen(true)}
          >
            <MenuIcon />
          </Button>
        </span>
        <div className="flex min-w-0 items-center gap-3">
          {topBarStart}
          {topBarMiddle}
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-3">
          {topBarEnd}
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="min-w-0 p-4 outline-none lg:px-8 lg:py-6"
      >
        {children}
      </main>
      <Sheet
        title={intl.formatMessage({ id: 'ds.shell.navigation' })}
        hideTitle
        side="start"
        padded={false}
        isOpen={open}
        onOpenChange={setOpen}
      >
        {navigation}
      </Sheet>
    </div>
  );
}
