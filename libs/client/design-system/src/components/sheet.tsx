import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  Dialog as AriaDialog,
  Heading,
  Modal,
  ModalOverlay,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import { Button } from './button';
import { CloseIcon } from './icons';

export interface SheetProps {
  readonly title: string;
  /** Hides the title (still read by screen readers), as for the menu. */
  readonly hideTitle?: boolean;
  /** start: navigation; end: details and filters. */
  readonly side?: 'start' | 'end';
  /** Leave out inside a DialogTrigger, which opens and closes it. */
  readonly isOpen?: boolean;
  readonly onOpenChange?: (isOpen: boolean) => void;
  /** false when the content brings its own spacing. */
  readonly padded?: boolean;
  readonly children: ReactNode;
}

/**
 * A panel along one edge: the menu on a phone, a record's details beside
 * a list. Focus stays inside until it closes, and Escape or a press
 * outside closes it.
 */
export function Sheet({
  title,
  hideTitle = false,
  side = 'end',
  isOpen,
  onOpenChange,
  padded = true,
  children,
}: SheetProps) {
  const intl = useIntl();
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="fixed inset-0 z-40 bg-overlay data-entering:animate-fade-in"
    >
      <Modal
        className={cx(
          'fixed inset-y-0 flex w-[min(360px,88vw)] flex-col border-border bg-surface shadow-3 outline-none data-entering:animate-fade-in',
          side === 'start' ? 'start-0 border-e' : 'end-0 border-s',
        )}
      >
        <AriaDialog className="flex min-h-0 flex-1 flex-col outline-none">
          <div
            className={cx(
              'flex h-14 shrink-0 items-center gap-3 px-4',
              hideTitle
                ? 'justify-end'
                : 'justify-between border-b border-border',
            )}
          >
            <Heading
              slot="title"
              className={
                hideTitle ? 'sr-only' : 'm-0 truncate text-h2 text-ink'
              }
            >
              {title}
            </Heading>
            <Button
              slot="close"
              variant="ghost"
              iconOnly
              aria-label={intl.formatMessage({ id: 'ds.overlay.close' })}
            >
              <CloseIcon />
            </Button>
          </div>
          <div
            className={cx('min-h-0 flex-1 overflow-y-auto', padded && 'p-4')}
          >
            {children}
          </div>
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
