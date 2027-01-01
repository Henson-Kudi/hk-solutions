import type { MyBusiness } from '@hk/contracts/core-api';
import { isSystemRoleKey } from '@hk/contracts/permissions';
import {
  BusinessList,
  PlainLayout,
  type ListedBusiness,
} from '@hk/client/design-system';
import type { ReactNode } from 'react';
import { useIntl, type IntlShape } from 'react-intl';
import { Navigate } from 'react-router';
import { AccountMenu, LoadFailedPage, Starting } from '../app/frame';
import { useServices } from '../app/services';
import { lastBusiness } from './choices';
import { useMyBusinesses } from './queries';

/** Two letters for a business's mark: "Boutique du Port" → "BP". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? [words[0]?.[0], words[words.length - 1]?.[0]]
      : [words[0]?.[0], words[0]?.[1]];
  return letters.join('').toLocaleUpperCase();
}

/** The person's role in words: a system role by name, any other "Member". */
export function roleLabel(intl: IntlShape, business: MyBusiness): string {
  if (business.isOwner) return intl.formatMessage({ id: 'web.role.owner' });
  return intl.formatMessage({
    id: isSystemRoleKey(business.roleKey)
      ? `web.role.${business.roleKey}`
      : 'web.role.other',
  });
}

export const businessPath = (businessId: string) => `/b/${businessId}`;

/**
 * "/": straight into the business last opened, or the only one; else the
 * list to choose from.
 */
export function StartPage() {
  const { storage } = useServices();
  const businesses = useMyBusinesses();
  if (businesses.isPending) return <Starting />;
  if (businesses.isError)
    return <LoadFailedPage onRetry={() => void businesses.refetch()} />;
  const list = businesses.data.businesses;
  const last = lastBusiness(storage);
  const direct =
    list.find((business) => business.businessId === last) ??
    (list.length === 1 ? list[0] : undefined);
  if (direct !== undefined)
    return <Navigate to={businessPath(direct.businessId)} replace />;
  return <Navigate to="/businesses" replace />;
}

export function ChooseBusinessPage() {
  const intl = useIntl();
  const businesses = useMyBusinesses();
  if (businesses.isPending) return <Starting />;
  if (businesses.isError)
    return <LoadFailedPage onRetry={() => void businesses.refetch()} />;
  const list = businesses.data.businesses;
  if (list.length === 0)
    return (
      <PlainLayout
        title={intl.formatMessage({ id: 'web.none.title' })}
        description={intl.formatMessage({ id: 'web.none.body' })}
        topBarEnd={<AccountMenu />}
      />
    );
  const regions = new Intl.DisplayNames([intl.locale], { type: 'region' });
  const listed: ListedBusiness[] = list.map((business) => ({
    id: business.businessId,
    name: business.name,
    initials: initialsOf(business.name),
    meta:
      business.status === 'SETUP'
        ? intl.formatMessage({ id: 'web.choose.setup' })
        : regions.of(business.country),
    badge: {
      label: roleLabel(intl, business),
      tone: business.isOwner ? 'brand' : 'neutral',
    },
    href: businessPath(business.businessId),
  }));
  return (
    <ChooseFrame count={list.length}>
      <BusinessList businesses={listed} />
    </ChooseFrame>
  );
}

function ChooseFrame({
  count,
  children,
}: {
  readonly count: number;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <PlainLayout
      title={intl.formatMessage({ id: 'web.choose.title' })}
      description={
        count > 0
          ? intl.formatMessage({ id: 'web.choose.description' }, { count })
          : undefined
      }
      topBarEnd={<AccountMenu />}
    >
      {children}
    </PlainLayout>
  );
}
