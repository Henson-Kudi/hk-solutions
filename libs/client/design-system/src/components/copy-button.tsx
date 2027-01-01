import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Button, type ButtonSize } from './button';
import { CheckIcon } from './icons';

export interface CopyButtonProps {
  /** What goes on the clipboard. */
  readonly text: string;
  /** The button's name: "Copy the key". */
  readonly label: string;
  readonly size?: ButtonSize;
}

/**
 * Puts text on the clipboard, and says "Copied" for a moment, to screen
 * readers too. Where the browser refuses, it says so: the text is in view
 * to select by hand.
 */
export function CopyButton({ text, label, size = 'sm' }: CopyButtonProps) {
  const intl = useIntl();
  const [state, setState] = useState<'idle' | 'copied' | 'refused'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('refused');
    }
    timer.current = setTimeout(() => setState('idle'), 2000);
  };

  return (
    <span className="inline-flex items-center gap-2">
      <Button size={size} onPress={() => void copy()}>
        {state === 'copied' && <CheckIcon />}
        {label}
      </Button>
      <span role="status" className="text-caption text-ink-muted">
        {state === 'copied' && intl.formatMessage({ id: 'ds.copy.done' })}
        {state === 'refused' && intl.formatMessage({ id: 'ds.copy.refused' })}
      </span>
    </span>
  );
}
