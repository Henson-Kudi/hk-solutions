# @hk/client/onboarding

The screens of setting a business up (row 4.3): the steps' frame, the
security check before the first question, the company and the person's
role. The app passes its country packs in, as `CountrySetup`; client
libraries do not import packs.

```tsx
<SecurityGate security={security} passkeys={passkeys}>
  <CompanyStep countries={[cmPack, aePack]} onboarding={onboarding} onStarted={({ businessId }) => navigate(`/b/${businessId}/setup`)} />
</SecurityGate>
```
