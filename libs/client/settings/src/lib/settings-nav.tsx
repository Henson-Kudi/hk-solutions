import {
  BackIcon,
  BookIcon,
  SideNav,
  type NavGroup,
} from '@hk/client/design-system';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageKey } from './pages';

const ICONS: Record<SettingsPageKey, ReactNode> = {
  accounts: <BookIcon />,
};

export interface SettingsNavProps {
  readonly business: { readonly name: string; readonly initials: string };
  /** The pages the person sees: settingsPagesFor(access). */
  readonly pages: readonly SettingsPageKey[];
  readonly current: SettingsPageKey | null;
  readonly hrefOf: (page: SettingsPageKey) => string;
  /** Back to the business's own screens. */
  readonly backHref: string;
}

/**
 * The settings menu: back to the app, then the pages in their groups.
 * A group without a page the person sees is left out.
 */
export function SettingsNav({
  business,
  pages,
  current,
  hrefOf,
  backHref,
}: SettingsNavProps) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const groups: NavGroup[] = [
    {
      id: 'back',
      items: [
        {
          id: 'back',
          label: t('settings.nav.back'),
          href: backHref,
          icon: <BackIcon />,
        },
      ],
    },
    ...SETTINGS_GROUPS.map((group) => ({
      id: group,
      label: t(`settings.group.${group}`),
      items: SETTINGS_PAGES.filter(
        (page) => page.group === group && pages.includes(page.key),
      ).map((page) => ({
        id: page.key,
        label: t(`settings.page.${page.key}`),
        href: hrefOf(page.key),
        icon: ICONS[page.key],
        isCurrent: current === page.key,
      })),
    })).filter((group) => group.items.length > 0),
  ];
  return <SideNav business={business} groups={groups} />;
}
