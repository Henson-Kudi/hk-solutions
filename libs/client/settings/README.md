# @hk/client/settings

The settings pages of a business (row 4.3d): the menu, and the pages as
they are built. First the chart of accounts: the accounts as a tree, found
by code or name, added beneath another, changed, archived and restored.

```tsx
<AppShell navigation={<SettingsNav business={business} pages={settingsPagesFor(access)} current="accounts" hrefOf={(page) => `/b/${id}/settings/${page}`} backHref={`/b/${id}`} />}>
  <ChartOfAccounts chart={chart} place={{ businessId: id }} rights={chartRightsOf(access)} branches={branches} frameworkName="SYSCOHADA" />
</AppShell>
```

The menu and the buttons follow the person's permissions. Core checks
every request again.
