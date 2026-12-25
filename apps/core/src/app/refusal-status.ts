import { DOCUMENT_ERRORS } from '@hk/core/documents/domain';
import { ENTITLEMENT_ERRORS } from '@hk/core/entitlements/domain';
import { FILE_ACCESS_ERRORS } from '@hk/core/assembly';
import { FILE_ERRORS } from '@hk/core/files/domain';
import { IDENTITY_ERRORS } from '@hk/core/identity/domain';
import { STAFF_ERRORS } from '@hk/core/staff/domain';
import { AppError } from '@hk/platform/errors';
import { isDomainError } from '@hk/platform/universal';
import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';

/**
 * The refusals of core whose HTTP status is not the one their kind gives.
 *
 * A refusal of the business has a kind (not found, conflict, forbidden …),
 * and the kind decides the status. Two answers have no kind of their own:
 *
 * - 401 "say who you are again": a session that is not live, a wrong
 *   password (ADR 0017). The gateway tells its client to sign in again.
 * - 402 "the business does not have this": a product that is not enabled,
 *   or is read-only (ADR 0045).
 * - 503 and 502 "the PDF service could not make it": unreachable or slow
 *   (retry later), or it refused the page (ADR 0111). Their kind is
 *   invariant, which would answer 500 and hide the reason.
 * - 503 "the invitation email could not go": a staff invitation is
 *   withdrawn when its email certainly was not sent (ADR 0122).
 * - 503 "files cannot be stored or read now": core has no object store
 *   (ADR 0112).
 * - 413 and 415 "too large", "not a type taken here": an upload refused
 *   for its size or its type (ADR 0112), so a client knows which.
 * - 429 "wait, then try again": a code asked for too soon or too often, a
 *   password sign-in locked after too many wrong ones (ADR 0080). The
 *   seconds to wait go in a Retry-After header as well as the details.
 *
 * Every other refusal keeps the status of its kind.
 */
export const STATUS_OF_REFUSAL: Readonly<Record<string, number>> = {
  [IDENTITY_ERRORS.SESSION_INVALID]: 401,
  [IDENTITY_ERRORS.CREDENTIALS_INVALID]: 401,
  // A staff session, or a staff invitation link, that is not live (ADR 0121).
  [STAFF_ERRORS.TOKEN_INVALID]: 401,
  // A wrong staff email or password, said the same for both (ADR 0122).
  [STAFF_ERRORS.CREDENTIALS_INVALID]: 401,
  // Too many wrong staff passwords or codes: wait (ADR 0120).
  [STAFF_ERRORS.LOCKED]: 429,
  // A staff invitation whose email could not go, so it was withdrawn.
  [STAFF_ERRORS.INVITE_NOT_SENT]: 503,
  [ENTITLEMENT_ERRORS.PRODUCT_NOT_ENABLED]: 402,
  [ENTITLEMENT_ERRORS.PRODUCT_READ_ONLY]: 402,
  [IDENTITY_ERRORS.OTP_RESEND_TOO_SOON]: 429,
  [IDENTITY_ERRORS.OTP_RESEND_LIMIT]: 429,
  [IDENTITY_ERRORS.ACCOUNT_LOCKED]: 429,
  // An invite sent again too soon (ADR 0084).
  [IDENTITY_ERRORS.INVITE_RESEND_TOO_SOON]: 429,
  // Too many wrong step-up answers (ADR 0086).
  [IDENTITY_ERRORS.STEP_UP_LOCKED]: 429,
  // A recovery started again within a day of a cancel (ADR 0090).
  [IDENTITY_ERRORS.RECOVERY_BLOCKED]: 429,
  [DOCUMENT_ERRORS.PDF_UNAVAILABLE]: 503,
  [DOCUMENT_ERRORS.PDF_FAILED]: 502,
  [FILE_ACCESS_ERRORS.UNAVAILABLE]: 503,
  [FILE_ERRORS.TOO_LARGE]: 413,
  [FILE_ERRORS.TYPE_NOT_ALLOWED]: 415,
  [FILE_ERRORS.TYPE_MISMATCH]: 415,
};

/** Retry-After, in whole seconds, when the refusal says how long to wait. */
const retryAfter = (
  status: number,
  details: Readonly<Record<string, unknown>>,
): Record<string, string> => {
  const seconds = details['retryAfterSeconds'];
  return status === 429 && typeof seconds === 'number' && seconds >= 0
    ? { 'Retry-After': String(Math.ceil(seconds)) }
    : {};
};

/** The same refusal, with the status it has over HTTP. Anything else is returned as it is. */
export const withStatusOfRefusal = (error: unknown): unknown => {
  if (!isDomainError(error)) {
    return error;
  }
  const status = STATUS_OF_REFUSAL[error.code];
  return status === undefined
    ? error
    : new AppError(error.code, status, error.message, {
        details: error.details,
        headers: retryAfter(status, error.details),
        cause: error,
      });
};

/** Installed for every route of core. */
@Injectable()
export class RefusalStatusInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next
      .handle()
      .pipe(
        catchError((error: unknown) =>
          throwError(() => withStatusOfRefusal(error)),
        ),
      );
  }
}
