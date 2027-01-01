/** Arabic-Indic and extended Arabic-Indic digits, as a phone set to Arabic types them. */
const ARABIC_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;

/** The text with Arabic-Indic digits turned into 0-9: "١٢٣" is "123". */
export function latinDigits(text: string): string {
  return text.replace(ARABIC_DIGITS, (digit) =>
    String(digit.charCodeAt(0) & 0xf),
  );
}
