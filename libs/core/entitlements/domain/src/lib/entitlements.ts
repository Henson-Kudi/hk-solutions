import {
  CORE,
  findMissingRequirements,
  isProductKey,
  type ProductKey,
  type ProductOrCore,
} from '@hk/contracts/product-manifest';
import { DomainError, err, ok, type Result } from '@hk/platform/universal';

/**
 * What a business may use, and how much of it is included (ADR 0045).
 *
 * A CLAIM says one source gives a business one product for a time:
 * a subscription, a trial, or a grant from HK. Claims are only ever
 * written by those three; every access check reads the claims and nothing
 * else. A product's standing is worked out from its claims and the time
 * now, on the server's clock:
 *
 *   until the end        TRIAL or ACTIVE   full use
 *   + the grace days     OVERDUE           full use, with warnings
 *   + 90 days            READ_ONLY         see and export, change nothing
 *   after                ARCHIVED          not offered; nothing is deleted
 *
 * The grace days are HK's to set (decided by Henson: 7 by default). `core`
 * is always on and needs no claim.
 *
 * A claim also says how much of each meter is INCLUDED: 5 users, 2
 * warehouses. Going past it is never refused (decided by Henson): each
 * extra is charged, and billing reads the extras from here.
 */

export const ENTITLEMENT_ERRORS = {
  /** The business does not have the product. HTTP 402. */
  PRODUCT_NOT_ENABLED: 'PRODUCT_NOT_ENABLED',
  /** The product is read-only: it can be seen and exported, not changed. HTTP 402. */
  PRODUCT_READ_ONLY: 'PRODUCT_READ_ONLY',
  ACCESS_DENIED: 'ENTITLEMENTS_ACCESS_DENIED',
  FIELD_INVALID: 'ENTITLEMENTS_FIELD_INVALID',
  /** A business tries each product once. */
  TRIAL_ALREADY_USED: 'ENTITLEMENTS_TRIAL_ALREADY_USED',
  /** The business already has the product: there is nothing to try. */
  ALREADY_ENABLED: 'ENTITLEMENTS_ALREADY_ENABLED',
  /** The product needs another the business would not have. Details name it. */
  REQUIREMENT_MISSING: 'ENTITLEMENTS_REQUIREMENT_MISSING',
  CLAIM_NOT_FOUND: 'ENTITLEMENTS_CLAIM_NOT_FOUND',
  /** Someone else changed it first. Read it again and retry. */
  CHANGED_MEANWHILE: 'ENTITLEMENTS_CHANGED_MEANWHILE',
} as const;

export const CLAIM_SOURCES = ['SUBSCRIPTION', 'TRIAL', 'GRANT'] as const;
export type ClaimSource = (typeof CLAIM_SOURCES)[number];

/** How much of each meter a claim includes: { users: 5, warehouses: 2 }. */
export type Included = Readonly<Record<string, number>>;

export interface Claim {
  id: string;
  product: ProductOrCore;
  source: ClaimSource;
  included: Included;
  /** ISO instants. Full use runs from `startsAt` until `endsAt`. */
  startsAt: string;
  endsAt: string;
  /** Why HK granted it. Null for a subscription or a trial. */
  reason: string | null;
  /** The HK staff member who granted it. */
  grantedBy: string | null;
  /** When it was taken back early; null while it stands. It is kept either way. */
  revokedAt: string | null;
  revokedBy: string | null;
}

export const STANDINGS = [
  'TRIAL',
  'ACTIVE',
  'OVERDUE',
  'READ_ONLY',
  'ARCHIVED',
] as const;
export type Standing = (typeof STANDINGS)[number];

/** The standings in which a product is fully usable. */
export const USABLE: readonly Standing[] = ['TRIAL', 'ACTIVE', 'OVERDUE'];

/** HK's own settings for how access ends. */
export interface AccessPolicy {
  /** Days of full use after a claim ends. */
  graceDays: number;
  /** Days of read-only use after the grace. */
  readOnlyDays: number;
}

export const DEFAULT_POLICY: AccessPolicy = { graceDays: 7, readOnlyDays: 90 };

export const POLICY_RULES = { maxGraceDays: 90, maxReadOnlyDays: 730 } as const;

export const GRANT_RULES = {
  /** A grant ends within a year; it can be given again. */
  maxDays: 366,
  reasonMinLength: 10,
  reasonMaxLength: 500,
} as const;

export const TRIAL_RULES = { maxDays: 366 } as const;

const DAY_MS = 86_400_000;

const invalid = (field: string, reason: string): DomainError =>
  new DomainError(ENTITLEMENT_ERRORS.FIELD_INVALID, 'A field is not valid.', {
    kind: 'validation',
    details: { field, reason },
  });

const timeOf = (instant: string): number => new Date(instant).getTime();

export const addDays = (instant: string, days: number): string =>
  new Date(timeOf(instant) + days * DAY_MS).toISOString();

/** HK's policy as staff set it: whole days, within bounds. */
export const parsePolicy = (input: {
  graceDays: unknown;
  readOnlyDays: unknown;
}): Result<AccessPolicy> => {
  const whole = (value: unknown, max: number): value is number =>
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max;
  if (!whole(input.graceDays, POLICY_RULES.maxGraceDays)) {
    return err(invalid('graceDays', 'invalid'));
  }
  if (!whole(input.readOnlyDays, POLICY_RULES.maxReadOnlyDays)) {
    return err(invalid('readOnlyDays', 'invalid'));
  }
  return ok({ graceDays: input.graceDays, readOnlyDays: input.readOnlyDays });
};

/** A product key, or "core" for what every business has. */
export const parseProduct = (value: unknown): Result<ProductOrCore> =>
  value === CORE || isProductKey(value)
    ? ok(value)
    : err(invalid('product', 'invalid'));

const METER = /^[a-z][a-z0-9_]{0,39}$/;

/** Included quantities: meter names in small letters, whole numbers from 0. */
export const parseIncluded = (value: unknown): Result<Included> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return err(invalid('included', 'invalid'));
  }
  const included: Record<string, number> = {};
  for (const [meter, quantity] of Object.entries(value)) {
    if (!METER.test(meter)) return err(invalid('included', 'meter_invalid'));
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 0 ||
      quantity > 1_000_000
    ) {
      return err(invalid('included', 'quantity_invalid'));
    }
    included[meter] = quantity;
  }
  return ok(included);
};

/**
 * Where a claim stands now; null before it starts, or once it was taken
 * back. A claim taken back gives nothing from that moment: no grace.
 */
export const standingOf = (
  claim: Claim,
  now: string,
  policy: AccessPolicy,
): Standing | null => {
  const at = timeOf(now);
  if (at < timeOf(claim.startsAt)) return null;
  if (claim.revokedAt !== null && at >= timeOf(claim.revokedAt)) return null;
  const end = timeOf(claim.endsAt);
  if (at < end) return claim.source === 'TRIAL' ? 'TRIAL' : 'ACTIVE';
  if (at < end + policy.graceDays * DAY_MS) return 'OVERDUE';
  if (at < end + (policy.graceDays + policy.readOnlyDays) * DAY_MS) {
    return 'READ_ONLY';
  }
  return 'ARCHIVED';
};

/** Best first: a paid product is ACTIVE even while a trial of it also runs. */
const RANK: readonly Standing[] = [
  'ACTIVE',
  'TRIAL',
  'OVERDUE',
  'READ_ONLY',
  'ARCHIVED',
];

/** What a business has of one product now. */
export interface Entitlement {
  product: ProductOrCore;
  standing: Standing;
  /** When full use ends: the latest end among the claims giving it. Null for core without a claim. */
  endsAt: string | null;
  /** When the next step comes: read-only after OVERDUE, archived after READ_ONLY. */
  nextChangeAt: string | null;
  included: Included;
}

/**
 * How much a product includes: the largest of what its subscription and
 * trial include, plus everything its grants add.
 */
const includedOf = (usable: readonly Claim[]): Record<string, number> => {
  const base: Record<string, number> = {};
  const granted: Record<string, number> = {};
  for (const claim of usable) {
    for (const [meter, quantity] of Object.entries(claim.included)) {
      if (claim.source === 'GRANT') {
        granted[meter] = (granted[meter] ?? 0) + quantity;
      } else {
        base[meter] = Math.max(base[meter] ?? 0, quantity);
      }
    }
  }
  for (const [meter, quantity] of Object.entries(granted)) {
    base[meter] = (base[meter] ?? 0) + quantity;
  }
  return base;
};

/**
 * Every product a business has a claim on, with where it stands now.
 * `core` is always there and always ACTIVE.
 */
export const entitlementsOf = (
  claims: readonly Claim[],
  now: string,
  policy: AccessPolicy,
): Entitlement[] => {
  const byProduct = new Map<
    ProductOrCore,
    { claim: Claim; standing: Standing }[]
  >();
  for (const claim of claims) {
    const standing = standingOf(claim, now, policy);
    if (standing === null) continue;
    byProduct.set(claim.product, [
      ...(byProduct.get(claim.product) ?? []),
      { claim, standing },
    ]);
  }
  if (!byProduct.has(CORE)) byProduct.set(CORE, []);

  const entitlements: Entitlement[] = [];
  for (const [product, held] of byProduct) {
    const best =
      product === CORE
        ? 'ACTIVE'
        : (RANK.find((standing) =>
            held.some((each) => each.standing === standing),
          ) ?? 'ARCHIVED');
    // The claims that count: those at the product's own standing, or any
    // usable one for core, which never lapses.
    const counting = held
      .filter((each) =>
        product === CORE
          ? USABLE.includes(each.standing)
          : USABLE.includes(best)
            ? USABLE.includes(each.standing)
            : each.standing === best,
      )
      .map((each) => each.claim);
    const ends = counting.map((claim) => claim.endsAt).sort();
    const endsAt = ends[ends.length - 1] ?? null;
    const nextChangeAt =
      endsAt === null || product === CORE
        ? null
        : best === 'TRIAL' || best === 'ACTIVE'
          ? endsAt
          : best === 'OVERDUE'
            ? addDays(endsAt, policy.graceDays)
            : best === 'READ_ONLY'
              ? addDays(endsAt, policy.graceDays + policy.readOnlyDays)
              : null;
    entitlements.push({
      product,
      standing: best,
      endsAt: product === CORE ? null : endsAt,
      nextChangeAt,
      included: USABLE.includes(best) ? includedOf(counting) : {},
    });
  }
  return entitlements.sort((a, b) =>
    a.product === b.product ? 0 : a.product < b.product ? -1 : 1,
  );
};

/** The products fully usable now, without core: what permissions and features ask. */
export const enabledProductsOf = (
  entitlements: readonly Entitlement[],
): ProductKey[] =>
  entitlements
    .filter(
      (each): each is Entitlement & { product: ProductKey } =>
        each.product !== CORE && USABLE.includes(each.standing),
    )
    .map((each) => each.product);

export type AccessMode = 'read' | 'write';

/**
 * Whether a product may be used this way. Reading works while the product
 * is read-only; nothing works once it is archived or was never had.
 */
export const judgeAccess = (
  entitlements: readonly Entitlement[],
  product: ProductOrCore,
  mode: AccessMode,
): Result<true> => {
  if (product === CORE) return ok(true);
  const standing = entitlements.find(
    (each) => each.product === product,
  )?.standing;
  if (standing !== undefined && USABLE.includes(standing)) return ok(true);
  if (standing === 'READ_ONLY') {
    return mode === 'read'
      ? ok(true)
      : err(
          new DomainError(
            ENTITLEMENT_ERRORS.PRODUCT_READ_ONLY,
            'This product is read-only until it is renewed.',
            { kind: 'forbidden', details: { product } },
          ),
        );
  }
  return err(
    new DomainError(
      ENTITLEMENT_ERRORS.PRODUCT_NOT_ENABLED,
      'The business does not have this product.',
      { kind: 'forbidden', details: { product } },
    ),
  );
};

/** How a quantity stands against what is included. */
export interface Usage {
  meter: string;
  /** Null when no claim meters it: nothing to count, nothing to charge. */
  included: number | null;
  used: number;
  /** How many are past what is included: each is charged. */
  extra: number;
}

/**
 * A meter's use across everything the business has. It never refuses: an
 * extra is allowed and charged (decided by Henson).
 */
export const usageOf = (
  entitlements: readonly Entitlement[],
  meter: string,
  used: number,
): Usage => {
  const metering = entitlements.filter((each) => meter in each.included);
  if (metering.length === 0) return { meter, included: null, used, extra: 0 };
  const included = metering.reduce(
    (sum, each) => sum + (each.included[meter] ?? 0),
    0,
  );
  return { meter, included, used, extra: Math.max(0, used - included) };
};

/**
 * Whether a business that has `enabled` may also have `product`: every
 * product it needs must be there. Details name the first one missing.
 */
export const judgeRequirements = (
  enabled: readonly ProductKey[],
  product: ProductOrCore,
): Result<true> => {
  if (product === CORE) return ok(true);
  const missing = findMissingRequirements([...enabled, product]).find(
    (each) => each.product === product,
  );
  return missing
    ? err(
        new DomainError(
          ENTITLEMENT_ERRORS.REQUIREMENT_MISSING,
          'The product needs another the business does not have.',
          {
            kind: 'conflict',
            details: { product, needs: JSON.stringify(missing.requirement) },
          },
        ),
      )
    : ok(true);
};

/** A trial's length, in whole days. */
export const parseTrialDays = (value: unknown): Result<number> =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= TRIAL_RULES.maxDays
    ? ok(value)
    : err(invalid('days', 'invalid'));

/** A grant as staff gave it: a reason, and an end within a year of now. */
export const parseGrant = (
  input: { reason: unknown; endsAt: unknown },
  now: string,
): Result<{ reason: string; endsAt: string }> => {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < GRANT_RULES.reasonMinLength) {
    return err(invalid('reason', 'too_short'));
  }
  if (reason.length > GRANT_RULES.reasonMaxLength) {
    return err(invalid('reason', 'too_long'));
  }
  const end =
    typeof input.endsAt === 'string' ? timeOf(input.endsAt) : Number.NaN;
  if (Number.isNaN(end)) return err(invalid('endsAt', 'required'));
  if (end <= timeOf(now)) return err(invalid('endsAt', 'in_the_past'));
  if (end > timeOf(now) + GRANT_RULES.maxDays * DAY_MS) {
    return err(invalid('endsAt', 'too_far'));
  }
  return ok({ reason, endsAt: new Date(end).toISOString() });
};
