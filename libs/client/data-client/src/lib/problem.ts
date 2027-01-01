/**
 * The problem body every API route answers a refusal with (RFC 9457,
 * @hk/platform/errors), read by its shape: server code is not for the
 * client. The forms lib reads it from here to put it in words.
 */
export interface ProblemBody {
  readonly status: number;
  /** Stable UPPER_SNAKE id; the client's words for it are "problem.<code>". */
  readonly code: string;
  /** Values for the message, such as the two currencies of a mismatch. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** On a REQUEST_INVALID: which fields, by dotted path ("lines.0.qty"). */
  readonly errors?: readonly ProblemFieldIssue[];
}

export interface ProblemFieldIssue {
  readonly path: string;
  readonly code: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function isProblemBody(value: unknown): value is ProblemBody {
  return (
    isRecord(value) &&
    typeof value['status'] === 'number' &&
    typeof value['code'] === 'string'
  );
}
