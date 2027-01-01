import { CopyButton, QrCode } from '@hk/client/design-system';
import { useIntl } from 'react-intl';

export interface AuthenticatorKeyProps {
  /** The otpauth:// address core prepared: what the QR code holds. */
  readonly uri: string;
  /** The same secret, for typing in by hand. */
  readonly secret: string;
}

/** "JBSWY3DPEHPK3PXP" as "JBSW Y3DP EHPK 3PXP": easier to type. */
export const groupedKey = (secret: string) =>
  secret.replace(/(.{4})(?=.)/g, '$1 ');

/**
 * The authenticator app's secret, to scan or to type: the QR code, and
 * beside it the key in groups of four, with a button to copy it.
 */
export function AuthenticatorKey({ uri, secret }: AuthenticatorKeyProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  return (
    <div className="flex flex-col items-center gap-5 rounded-md border border-border bg-surface p-5 sm:flex-row">
      <QrCode value={uri} label={t('auth.secure.qrLabel')} size={168} />
      <div className="flex min-w-0 flex-col gap-2 self-stretch sm:self-center">
        <span className="text-label text-ink-muted">
          {t('auth.secure.keyLabel')}
        </span>
        <code
          dir="ltr"
          className="font-mono text-h3 break-all text-ink select-all"
        >
          {groupedKey(secret)}
        </code>
        <span>
          <CopyButton text={secret} label={t('auth.secure.copyKey')} />
        </span>
      </div>
    </div>
  );
}
