import type {
  BillingPort,
  OnboardingPort,
  Place,
} from '@hk/client/data-client';
import {
  Amount,
  Badge,
  Banner,
  Button,
  CheckCards,
  SegmentedControl,
} from '@hk/client/design-system';
import { problemOf } from '@hk/client/forms';
import type {
  HomeFocusKey,
  OfferView,
  ProductsChosen,
  QuoteView,
} from '@hk/contracts/core-api';
import type { ProductKey } from '@hk/contracts/product-manifest';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { OnboardingFrame } from './frame';
import {
  monthsFree,
  neededByOf,
  startingSelection,
  tick,
  untick,
} from './products';
import type { StartingPoint } from './start-step';
import { Footer } from './step-parts';

type Cycle = 'monthly' | 'yearly';

/** The core of HK, in the list though never chosen. */
const CORE = 'core';

export interface ProductsStepProps {
  readonly billing: BillingPort;
  readonly onboarding: OnboardingPort;
  readonly place: Place;
  /** The person's role: it decides what is ticked to start with. */
  readonly focus: HomeFocusKey | null;
  /** How the step bar names the fifth step. */
  readonly startingPoint?: StartingPoint;
  /** Once the subscription and its trials have started, or were there. */
  readonly onDone: (chosen: ProductsChosen) => void;
  readonly onBack?: () => void;
  readonly topEnd?: ReactNode;
  /** The Idempotency-Key of a new try. */
  readonly newKey?: () => string;
}

/**
 * The last step of onboarding (row 4.3c3): the products the business
 * switches on, what they cost, and the trial. Whatever is ticked brings
 * what it needs; what another ticked product needs cannot be unticked.
 * Every price is the server's quote.
 */
export function ProductsStep({
  billing,
  onboarding,
  place,
  focus,
  startingPoint,
  onDone,
  onBack,
  topEnd,
  newKey = () => crypto.randomUUID(),
}: ProductsStepProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [offer, setOffer] = useState<OfferView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { businessId } = place;

  useEffect(() => {
    const stop = new AbortController();
    setFailed(null);
    billing.offer({ businessId }, stop.signal).then(
      (next) => {
        if (!stop.signal.aborted) setOffer(next);
      },
      (error: unknown) => {
        if (stop.signal.aborted) return;
        setFailed(
          problemOf(error)?.code === 'BILLING_PRICE_BOOK_NOT_FOUND'
            ? 'onboarding.products.notSold'
            : 'onboarding.products.failed',
        );
      },
    );
    return () => stop.abort();
  }, [billing, businessId, attempt]);

  return (
    <OnboardingFrame
      step="products"
      startingPoint={startingPoint}
      title={t('onboarding.products.title')}
      description={t('onboarding.products.description')}
      topEnd={topEnd}
    >
      {failed !== null ? (
        <>
          <Banner tone="danger" title={t(failed)} announce>
            <div className="mt-3">
              <Button onPress={() => setAttempt((n) => n + 1)}>
                {t('onboarding.retry')}
              </Button>
            </div>
          </Banner>
          <Footer onBack={onBack}>
            <span />
          </Footer>
        </>
      ) : offer === null ? null : (
        <Picker
          offer={offer}
          billing={billing}
          onboarding={onboarding}
          place={place}
          focus={focus}
          onDone={onDone}
          onBack={onBack}
          newKey={newKey}
        />
      )}
    </OnboardingFrame>
  );
}

interface PickerProps {
  readonly offer: OfferView;
  readonly billing: BillingPort;
  readonly onboarding: OnboardingPort;
  readonly place: Place;
  readonly focus: HomeFocusKey | null;
  readonly onDone: (chosen: ProductsChosen) => void;
  readonly onBack: (() => void) | undefined;
  readonly newKey: () => string;
}

function Picker({
  offer,
  billing,
  onboarding,
  place,
  focus,
  onDone,
  onBack,
  newKey,
}: PickerProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const nameOf = (key: ProductKey) => t(`onboarding.product.${key}`);
  const list = (keys: readonly ProductKey[]) =>
    new Intl.ListFormat(intl.locale, { type: 'conjunction' }).format(
      keys.map(nameOf),
    );

  const [selection, setSelection] = useState<ProductKey[]>(() =>
    startingSelection(offer, focus),
  );
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [refused, setRefused] = useState<{
    key: ProductKey;
    by: ProductKey[];
  } | null>(null);
  const [quote, setQuote] = useState<QuoteView | null>(null);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [key, setKey] = useState(newKey);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);

  const { businessId } = place;
  const quoteOf = useCallback(
    (products: readonly ProductKey[], on: Cycle, signal: AbortSignal) =>
      billing.quote(
        { businessId },
        { products: [...products], cycle: on },
        signal,
      ),
    [billing, businessId],
  );
  useEffect(() => {
    if (selection.length === 0) {
      setQuote(null);
      return;
    }
    const stop = new AbortController();
    setQuoteFailed(false);
    quoteOf(selection, cycle, stop.signal).then(
      (next) => {
        if (!stop.signal.aborted) setQuote(next);
      },
      () => {
        if (!stop.signal.aborted) setQuoteFailed(true);
      },
    );
    return () => stop.abort();
  }, [quoteOf, selection, cycle, quoteAttempt]);

  const neededBy = neededByOf(selection);
  const change = (next: readonly string[]) => {
    setEmpty(false);
    setStartFailed(null);
    const chosen = new Set(next);
    const added = offer.products.find(
      (product) => chosen.has(product.key) && !selection.includes(product.key),
    );
    if (added !== undefined) {
      setRefused(null);
      setSelection(tick(selection, added.key, offer));
      return;
    }
    const removed = selection.find((each) => !chosen.has(each));
    if (removed === undefined) return;
    const outcome = untick(selection, removed);
    if (outcome.ok) {
      setRefused(null);
      setSelection(outcome.selection);
    } else {
      setRefused({ key: removed, by: outcome.neededBy });
    }
  };

  const start = async () => {
    if (selection.length === 0) {
      setEmpty(true);
      return;
    }
    setStarting(true);
    setStartFailed(null);
    try {
      onDone(
        await onboarding.chooseProducts(
          { businessId },
          { products: selection, cycle },
          key,
        ),
      );
    } catch (error) {
      const problem = problemOf(error);
      // A refusal needs a new key; a lost answer keeps its own.
      if (problem !== undefined) setKey(newKey());
      setStartFailed(
        problem?.code !== undefined &&
          intl.messages[`problem.${problem.code}`] !== undefined
          ? `problem.${problem.code}`
          : 'onboarding.products.startFailed',
      );
    } finally {
      setStarting(false);
    }
  };

  const free = monthsFree(offer);
  const yearly = cycle === 'yearly';

  return (
    <div className="flex flex-col gap-6">
      <CheckCards
        label={t('onboarding.products.choose')}
        labelVisible
        selectedIds={selection}
        onChange={change}
        options={[
          {
            id: CORE,
            title: t('onboarding.product.core'),
            description: t('onboarding.product.core.text'),
            badge: <Badge>{t('onboarding.products.alwaysOn')}</Badge>,
            isLocked: true,
          },
          ...offer.products.map((product) => {
            const by = neededBy[product.key];
            return {
              id: product.key,
              title: nameOf(product.key),
              description: t(`onboarding.product.${product.key}.text`),
              badge:
                product.status === 'BETA' ? (
                  <Badge tone="warning">{t('onboarding.products.beta')}</Badge>
                ) : undefined,
              note:
                by === undefined
                  ? undefined
                  : t('onboarding.products.neededBy', { products: list(by) }),
            };
          }),
        ]}
      />

      {refused !== null && (
        <Banner
          tone="info"
          title={t('onboarding.products.needed', {
            product: nameOf(refused.key),
            products: list(refused.by),
          })}
          announce
        />
      )}

      <section
        aria-labelledby="your-plan"
        className="flex flex-col gap-4 rounded-md border border-border bg-surface p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="your-plan" className="m-0 text-h2 text-ink">
            {t('onboarding.products.plan')}
          </h2>
          <SegmentedControl
            label={t('onboarding.products.cycle')}
            selectedId={cycle}
            onSelect={(id) => setCycle(id === 'yearly' ? 'yearly' : 'monthly')}
            options={[
              { id: 'monthly', label: t('onboarding.products.monthly') },
              { id: 'yearly', label: t('onboarding.products.yearly') },
            ]}
          />
        </div>
        <p className="m-0 text-ink-muted">
          {selection.length === 0
            ? t('onboarding.products.none')
            : t('onboarding.products.count', {
                count: selection.length,
                products: list(selection),
              })}
        </p>
        {quoteFailed ? (
          <Banner
            tone="danger"
            title={t('onboarding.products.quoteFailed')}
            announce
          >
            <div className="mt-3">
              <Button onPress={() => setQuoteAttempt((n) => n + 1)}>
                {t('onboarding.retry')}
              </Button>
            </div>
          </Banner>
        ) : quote !== null && selection.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-caption text-ink-muted">
              {t(
                yearly
                  ? 'onboarding.products.perYear'
                  : 'onboarding.products.perMonth',
              )}
            </span>
            <span aria-live="polite">
              <Amount
                amount={quote.total}
                currency={quote.currency}
                size="xl"
              />
            </span>
            {yearly && free > 0 && (
              <span className="text-body text-ink-muted">
                {t('onboarding.products.yearlySaving', { months: free })}
              </span>
            )}
          </div>
        ) : null}
        <p className="m-0 text-body text-ink">
          {offer.trialDays > 0
            ? t('onboarding.products.trial', { days: offer.trialDays })
            : t('onboarding.products.noTrial')}
        </p>
      </section>

      {empty && (
        <Banner
          tone="danger"
          title={t('onboarding.products.chooseOne')}
          announce
        />
      )}
      {startFailed !== null && (
        <Banner tone="danger" title={t(startFailed)} announce />
      )}

      <Footer onBack={onBack}>
        <Button
          variant="primary"
          size="lg"
          isDisabled={starting}
          onPress={() => void start()}
        >
          {t(
            offer.trialDays > 0
              ? 'onboarding.products.startTrial'
              : 'onboarding.products.start',
          )}
        </Button>
      </Footer>
    </div>
  );
}
