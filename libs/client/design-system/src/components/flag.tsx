import { useEffect, useState, type ComponentType, type SVGProps } from 'react';

type Flags = Readonly<
  Record<string, ComponentType<SVGProps<SVGSVGElement>> | undefined>
>;

let flags: Flags | null = null;
let loading: Promise<void> | null = null;

/**
 * Loads every flag, once. They are 58 KB, so they come in their own file
 * after the page: the first page a person sees (sign-in) does not wait for
 * them. Storybook loads them before each story, for steady screenshots.
 */
export function preloadFlags(): Promise<void> {
  loading ??= import('country-flag-icons/react/3x2').then((module) => {
    flags = module as unknown as Flags;
  });
  return loading;
}

/** A country's flag, 3 by 2; a blank of the same size until the flags arrive. */
export function Flag({ country }: { readonly country: string }) {
  const [, setLoaded] = useState(flags !== null);
  useEffect(() => {
    if (flags !== null) return;
    let live = true;
    void preloadFlags().then(() => {
      if (live) setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);
  const Shape = flags?.[country];
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-3.5 w-[21px] shrink-0 overflow-hidden rounded-xs bg-surface-sunken shadow-[0_0_0_1px_var(--border)]"
    >
      {Shape !== undefined && <Shape className="size-full" />}
    </span>
  );
}
