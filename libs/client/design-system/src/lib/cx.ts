/** Joins class names, leaving out the ones a condition turned off. */
export const cx = (
  ...parts: ReadonlyArray<string | false | null | undefined>
) => parts.filter(Boolean).join(' ');
