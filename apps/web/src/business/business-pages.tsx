import { Badge, Banner, Card, PageHeader } from '@hk/client/design-system';
import type { EntitlementView } from '@hk/contracts/core-api';
import { useIntl } from 'react-intl';
import { Navigate, useParams } from 'react-router';
import { businessPath } from './choose-business';
import { useBusiness } from './business-layout';
import { isSectionKey } from './sections';

const STANDING_TONE = {
  TRIAL: 'brand',
  ACTIVE: 'positive',
  OVERDUE: 'warning',
  READ_ONLY: 'warning',
  ARCHIVED: 'neutral',
} as const;

/**
 * A business's home: for now, what it has and where each product stands.
 * The first day's tasks and the money position (the designs' Home) come
 * with onboarding (row 4.3) and the products.
 */
export function HomePage() {
  const intl = useIntl();
  const { business, entitlements } = useBusiness();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={business.name}
        description={intl.formatMessage({ id: 'web.home.description' })}
      />
      <Card title={intl.formatMessage({ id: 'web.home.products' })}>
        <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
          {entitlements.map((entitlement) => (
            <ProductRow key={entitlement.product} entitlement={entitlement} />
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ProductRow({
  entitlement,
}: {
  readonly entitlement: EntitlementView;
}) {
  const intl = useIntl();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
      <span className="font-medium">
        {intl.formatMessage({ id: `web.product.${entitlement.product}` })}
      </span>
      {entitlement.endsAt !== null && (
        <span className="text-caption text-ink-muted">
          {intl.formatMessage(
            { id: 'web.home.until' },
            {
              date: intl.formatDate(entitlement.endsAt, {
                dateStyle: 'medium',
              }),
            },
          )}
        </span>
      )}
      {entitlement.product !== 'core' && (
        <span className="ms-auto">
          <Badge tone={STANDING_TONE[entitlement.standing]}>
            {intl.formatMessage({ id: `web.standing.${entitlement.standing}` })}
          </Badge>
        </span>
      )}
    </li>
  );
}

/**
 * /b/:businessId/:section. Each product's screens come in its own row;
 * until then the page says so. A section the person may not see is not
 * there for them, so the address leads home.
 */
export function SectionPage() {
  const intl = useIntl();
  const { section: key } = useParams();
  const { business, sections } = useBusiness();
  const section = sections.find((each) => each.key === key);
  if (!isSectionKey(key) || section === undefined)
    return <Navigate to={businessPath(business.businessId)} replace />;
  const title = intl.formatMessage({ id: `web.nav.${section.key}` });
  const product = intl.formatMessage({ id: `web.product.${section.product}` });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={title} />
      {section.state === 'locked' ? (
        <Banner
          tone="info"
          title={intl.formatMessage({ id: 'web.section.locked.title' })}
        >
          {intl.formatMessage({ id: 'web.section.locked.body' }, { product })}
        </Banner>
      ) : (
        <>
          {section.state === 'read_only' && (
            <Banner
              tone="warning"
              title={intl.formatMessage({ id: 'web.standing.READ_ONLY' })}
            >
              {intl.formatMessage({ id: 'web.section.readOnly' }, { product })}
            </Banner>
          )}
          <Card title={intl.formatMessage({ id: 'web.section.soon.title' })}>
            <p className="m-0 text-ink-muted">
              {intl.formatMessage({ id: 'web.section.soon.body' })}
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
