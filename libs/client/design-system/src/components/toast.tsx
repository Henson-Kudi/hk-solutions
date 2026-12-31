import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useIntl } from 'react-intl';
import {
  Text,
  // React Aria's Toast is still marked unstable (1.23): this file is the
  // only one that names it, so a change there changes only this file.
  UNSTABLE_Toast as AriaToast,
  UNSTABLE_ToastContent as AriaToastContent,
  UNSTABLE_ToastQueue as AriaToastQueue,
  UNSTABLE_ToastRegion as AriaToastRegion,
  type QueuedToast,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import { Button } from './button';
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  InfoIcon,
  WarningIcon,
} from './icons';

export type ToastTone = 'positive' | 'info' | 'warning' | 'danger';

export interface ToastMessage {
  /** What happened, as "Invoice INV-0043 issued". */
  readonly title: string;
  readonly description?: string;
  readonly tone?: ToastTone;
}

export interface Toasts {
  /** Shows a toast; returns its id, to close it early. */
  show(message: ToastMessage): string;
  close(id: string): void;
}

/**
 * How long a positive or info toast stays. Warnings and errors stay until
 * closed: an important message is never lost to a timer (WCAG 2.2.1).
 */
export const TOAST_TIMEOUT_MS = 6000;
const STAYS_OPEN: ReadonlySet<ToastTone> = new Set(['warning', 'danger']);

const ToastsContext = createContext<Toasts | null>(null);

/** The app's toasts; ClientProvider provides them. */
export function useToast(): Toasts {
  const toasts = useContext(ToastsContext);
  if (toasts === null)
    throw new Error('useToast needs a ClientProvider above it.');
  return toasts;
}

/** One queue per app, and the region its toasts appear in. */
export function ToastHost({ children }: { readonly children: ReactNode }) {
  const [queue] = useState(
    () => new AriaToastQueue<ToastMessage>({ maxVisibleToasts: 3 }),
  );
  const toasts = useMemo<Toasts>(
    () => ({
      show: (message) =>
        queue.add(
          message,
          STAYS_OPEN.has(message.tone ?? 'positive')
            ? {}
            : { timeout: TOAST_TIMEOUT_MS },
        ),
      close: (id) => queue.close(id),
    }),
    [queue],
  );
  return (
    <ToastsContext.Provider value={toasts}>
      {children}
      <AriaToastRegion
        queue={queue}
        className="fixed end-4 bottom-4 z-50 flex w-[min(380px,calc(100vw-2rem))] flex-col-reverse gap-2 outline-none"
      >
        {({ toast }) => <ToastCard toast={toast} />}
      </AriaToastRegion>
    </ToastsContext.Provider>
  );
}

const LOOK: Record<ToastTone, { icon: string; Icon: typeof InfoIcon }> = {
  positive: { icon: 'text-positive', Icon: CheckIcon },
  info: { icon: 'text-brand-ink', Icon: InfoIcon },
  warning: { icon: 'text-warning', Icon: WarningIcon },
  danger: { icon: 'text-danger', Icon: AlertIcon },
};

function ToastCard({ toast }: { readonly toast: QueuedToast<ToastMessage> }) {
  const intl = useIntl();
  const tone = toast.content.tone ?? 'positive';
  const { icon, Icon } = LOOK[tone];
  return (
    <AriaToast
      toast={toast}
      className={cx(
        'flex items-start gap-3 rounded-md border bg-surface-raised p-3 shadow-3 outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus-ring',
        tone === 'danger' ? 'border-danger' : 'border-border',
      )}
    >
      <Icon className={cx('mt-0.5 size-5 shrink-0', icon)} />
      <AriaToastContent className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Text slot="title" className="text-label font-semibold text-ink">
          {toast.content.title}
        </Text>
        {toast.content.description !== undefined && (
          <Text slot="description" className="text-caption text-ink-muted">
            {toast.content.description}
          </Text>
        )}
      </AriaToastContent>
      <Button
        slot="close"
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={intl.formatMessage({ id: 'ds.overlay.close' })}
      >
        <CloseIcon />
      </Button>
    </AriaToast>
  );
}
