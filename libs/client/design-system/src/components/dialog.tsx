import type { ReactNode } from 'react';
import {
  Dialog as AriaDialog,
  Heading,
  Modal,
  ModalOverlay,
} from 'react-aria-components';

export interface DialogProps {
  readonly title: string;
  readonly children: ReactNode;
  /**
   * The buttons, the main one last. A Button with slot="close" closes
   * the dialog.
   */
  readonly actions?: ReactNode;
  /**
   * alertdialog: a decision that needs an answer, as deleting. It can't
   * be dismissed by Escape or a press outside, only by its buttons.
   */
  readonly role?: 'dialog' | 'alertdialog';
  /** Leave out inside a DialogTrigger, which opens and closes it. */
  readonly isOpen?: boolean;
  readonly onOpenChange?: (isOpen: boolean) => void;
}

/** A question or a short task over the page. Focus returns where it was. */
export function Dialog({
  title,
  children,
  actions,
  role = 'dialog',
  isOpen,
  onOpenChange,
}: DialogProps) {
  const isAlert = role === 'alertdialog';
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={!isAlert}
      isKeyboardDismissDisabled={isAlert}
      className="fixed inset-0 z-40 grid place-items-center overflow-y-auto bg-overlay p-6 data-entering:animate-fade-in"
    >
      <Modal className="w-[min(480px,100%)] overflow-hidden rounded-lg bg-surface-raised shadow-3 outline-none data-entering:animate-pop-in">
        <AriaDialog role={role} className="outline-none">
          <div className="px-6 pt-5 pb-2">
            <Heading slot="title" className="m-0 text-h2 text-ink">
              {title}
            </Heading>
          </div>
          <div className="px-6 pb-5 text-body text-ink-muted">{children}</div>
          {actions !== undefined && (
            <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-surface-sunken px-6 py-4">
              {actions}
            </div>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
