import { useMemo } from 'react';
import { encode } from 'uqr';

export interface QrCodeProps {
  /** What the code holds: an otpauth:// address, a link. */
  readonly value: string;
  /** What it is, read by screen readers: "QR code for your authenticator app". */
  readonly label: string;
  /** Its width and height in pixels. 176 by default. */
  readonly size?: number;
}

/** The quiet zone the QR standard asks for, in modules. */
const QUIET = 4;

/**
 * A QR code, drawn as one SVG path so it stays sharp at any size. Always
 * dark on white, in dark mode too: phone cameras read that best. Show
 * what it holds as text beside it, for someone who cannot scan.
 */
export function QrCode({ value, label, size = 176 }: QrCodeProps) {
  const { path, width } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: QUIET });
    let d = '';
    qr.data.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        if (!row[x]) {
          x += 1;
          continue;
        }
        // One rectangle per run of dark modules: a shorter path.
        const start = x;
        while (x < row.length && row[x]) x += 1;
        d += `M${start} ${y}h${x - start}v1h${start - x}z`;
      }
    });
    return { path: d, width: qr.size };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${width} ${width}`}
      shapeRendering="crispEdges"
      className="block rounded-sm"
    >
      {/* White in the SVG itself: the theme's colours never reach it. */}
      <rect width={width} height={width} rx={QUIET / 2} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
