import { formatAmountToParts, type AmountOptions } from '@hk/client/i18n';
import { useIntl } from 'react-intl';
import { cx } from '../lib/cx';

/** Intl's invisible direction marks: the isolated unit needs none. */
const BIDI_MARKS_ONLY = /^[\u200e\u200f\u061c]+$/;

export interface AmountProps extends AmountOptions {
  /** The decimal string the API sent: never a JS number. */
  readonly amount: string;
  readonly currency: string;
  /**
   * in: money in, in green with its "+"; negative: in red with its "-";
   * auto: red when it is below zero. The sign is always shown with the colour.
   */
  readonly tone?: 'plain' | 'in' | 'negative' | 'auto';
  /** xl: the headline figure of a tile or the total of a document. */
  readonly size?: 'md' | 'xl';
}

/**
 * An amount of money in the locale's own way, with tabular figures so a
 * column lines up, and the currency set quieter than the figure.
 *
 * Always one left-to-right unit, isolated from the text around it: in an
 * Arabic paragraph, Intl's direction marks would otherwise put the currency
 * on one side of a plain amount and on the other of a signed one, and a
 * column must read the same on every row.
 */
export function Amount({
  amount,
  currency,
  tone = 'plain',
  size = 'md',
  currencyDisplay,
  signed,
}: AmountProps) {
  const { locale } = useIntl();
  const isIn = tone === 'in';
  const isNegative =
    tone === 'negative' || (tone === 'auto' && amount.startsWith('-'));
  const parts = formatAmountToParts(locale, amount, currency, {
    currencyDisplay,
    signed: signed ?? isIn,
  });
  return (
    <span
      dir="ltr"
      className={cx(
        'whitespace-nowrap tabular-nums lining-nums [unicode-bidi:isolate]',
        size === 'xl' ? 'text-amount-xl' : 'font-medium',
        isIn && 'text-positive',
        isNegative && 'text-danger',
      )}
    >
      {parts
        .filter(({ value }) => !BIDI_MARKS_ONLY.test(value))
        .map((part, index) =>
          part.type === 'currency' ? (
            <span
              key={index}
              className="text-[0.86em] font-normal text-ink-muted"
            >
              {part.value}
            </span>
          ) : (
            part.value
          ),
        )}
    </span>
  );
}
