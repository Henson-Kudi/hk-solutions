import type { OnboardingPort } from '@hk/client/data-client';
import {
  Badge,
  Banner,
  Button,
  Select,
  type SelectOption,
} from '@hk/client/design-system';
import {
  Form,
  FormProblem,
  FormSelect,
  FormTextField,
  SubmitButton,
  choice,
  useZodForm,
} from '@hk/client/forms';
import { inLanguage } from '@hk/client/i18n';
import type {
  BusinessStarted,
  RegistrationChecked,
} from '@hk/contracts/core-api';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useIntl, type IntlShape } from 'react-intl';
import { z } from 'zod';
import {
  fieldsAtStart,
  type CountrySetup,
  type SetupField,
} from './country-setup';
import { OnboardingFrame } from './frame';

export interface CompanyStepProps {
  /** The countries HK serves, from their packs. */
  readonly countries: readonly CountrySetup[];
  /** Where the form starts: the browser's country, when served. */
  readonly defaultCountry?: string;
  readonly onboarding: OnboardingPort;
  /** Called once the business exists. */
  readonly onStarted: (started: BusinessStarted, name: string) => void;
  readonly topEnd?: ReactNode;
  /** Makes the form's idempotency key; a random UUID by default. */
  readonly newKey?: () => string;
}

/**
 * Step 1: the business's name, country, legal form and fiscal year, and
 * the registration details its country needs from the start (ADR 0139).
 * Those that may wait are offered, not asked: they wait as tasks on Home.
 *
 * Before starting, the numbers typed are checked against the person's
 * other businesses. A number already held there is a warning only: two
 * branches of one company can share one.
 */
export function CompanyStep({
  countries,
  defaultCountry,
  onboarding,
  onStarted,
  topEnd,
  newKey,
}: CompanyStepProps) {
  const intl = useIntl();
  const first =
    countries.find((each) => each.code === defaultCountry) ?? countries[0];
  const [code, setCode] = useState(first?.code ?? '');
  const name = useRef('');
  // One key for the business, kept across tries: a retry makes one.
  const key = useRef<string | null>(null);
  const country = countries.find((each) => each.code === code);
  return (
    <OnboardingFrame
      step="company"
      title={intl.formatMessage({ id: 'onboarding.company.title' })}
      description={
        country === undefined
          ? undefined
          : intl.formatMessage(
              { id: 'onboarding.company.description' },
              { country: inLanguage(country.name, intl.locale) },
            )
      }
      topEnd={topEnd}
    >
      {country !== undefined && (
        <CompanyForm
          // A new country asks different things: a fresh form, with the
          // name kept.
          key={country.code}
          country={country}
          countries={countries}
          onCountry={(next) => {
            key.current = null;
            setCode(next);
          }}
          defaultName={name.current}
          onName={(value) => {
            name.current = value;
          }}
          onSubmit={async (request) => {
            key.current ??= (newKey ?? (() => crypto.randomUUID()))();
            const started = await onboarding.startBusiness(
              request,
              key.current,
            );
            onStarted(started, request.name);
          }}
          onboarding={onboarding}
        />
      )}
    </OnboardingFrame>
  );
}

type StartRequest = Parameters<OnboardingPort['startBusiness']>[0];

const NAME_MAX = 200;

/**
 * The registration details, checked as core checks them: each required
 * from the start is there, and each number passes the country's own check.
 */
function registrationSchema(country: CountrySetup) {
  const start = new Set(fieldsAtStart(country).map((field) => field.key));
  return z
    .record(z.string(), z.string().nullable())
    .superRefine((values, context) => {
      for (const field of country.business.registrationFields) {
        const value = (values[field.key] ?? '').trim();
        if (value === '') {
          if (start.has(field.key))
            context.addIssue({
              code: 'custom',
              path: [field.key],
              message: 'forms.error.required',
            });
          continue;
        }
        if (
          field.kind === 'text' &&
          field.validate !== undefined &&
          !field.validate(value).ok
        )
          context.addIssue({
            code: 'custom',
            path: [field.key],
            message: 'onboarding.company.numberInvalid',
          });
      }
    });
}

function schemaFor(country: CountrySetup) {
  return z.object({
    name: z.string().trim().min(1).max(NAME_MAX),
    legalForm: choice(),
    fiscalYearStartMonth: choice(),
    registration: registrationSchema(country),
  });
}

/**
 * A registration field's place in the form. The form's type knows only
 * its fixed fields; these keys come from the country's pack, and each
 * holds text (or null, for a select not chosen yet), as "name" does.
 */
const registrationPath = (key: string) => `registration.${key}` as 'name';

/** The months, named the locale's way: "January" … "December". */
function months(intl: IntlShape): SelectOption[] {
  const format = new Intl.DateTimeFormat(intl.locale, {
    month: 'long',
    timeZone: 'UTC',
  });
  return Array.from({ length: 12 }, (_, index) => ({
    id: String(index + 1),
    label: format.format(Date.UTC(2027, index, 1)),
  }));
}

interface CompanyFormProps {
  readonly country: CountrySetup;
  readonly countries: readonly CountrySetup[];
  readonly onCountry: (code: string) => void;
  readonly defaultName: string;
  readonly onName: (name: string) => void;
  readonly onSubmit: (request: StartRequest) => Promise<void>;
  readonly onboarding: OnboardingPort;
}

function CompanyForm({
  country,
  countries,
  onCountry,
  defaultName,
  onName,
  onSubmit,
  onboarding,
}: CompanyFormProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const moreId = useId();
  const schema = useMemo(() => schemaFor(country), [country]);
  const atStart = fieldsAtStart(country);
  const later = country.business.registrationFields.filter(
    (field) => !atStart.includes(field),
  );
  const form = useZodForm(schema, {
    defaultValues: {
      name: defaultName,
      legalForm: null,
      fiscalYearStartMonth: String(country.fiscal.defaultYearStartMonth),
      registration: Object.fromEntries(
        country.business.registrationFields.map((field) => [
          field.key,
          field.kind === 'select' ? null : '',
        ]),
      ),
    },
  });
  const typedName = form.watch('name');
  useEffect(() => onName(typedName ?? ''), [typedName, onName]);
  const [more, setMore] = useState(false);
  // Fields another business has, as last checked, and what was checked.
  const [shared, setShared] = useState<{
    readonly found: RegistrationChecked['shared'];
    readonly numbers: string;
  } | null>(null);
  const currency = country.currencies.functional[0];
  const monthOptions = useMemo(() => months(intl), [intl]);
  const start = Number(form.watch('fiscalYearStartMonth') ?? 1);
  const end = monthOptions[(start + 10) % 12]?.label ?? '';

  const label = (field: SetupField) => inLanguage(field.label, intl.locale);
  const fieldOf = (field: SetupField, required: boolean) =>
    field.kind === 'select' ? (
      <FormSelect
        key={field.key}
        control={form.control}
        name={registrationPath(field.key)}
        label={label(field)}
        isRequired={required}
        placeholder={t('onboarding.company.choose')}
        options={(field.options ?? []).map((option) => ({
          id: option.key,
          label: inLanguage(option.label, intl.locale),
        }))}
      />
    ) : (
      <FormTextField
        key={field.key}
        control={form.control}
        name={registrationPath(field.key)}
        label={label(field)}
        isRequired={required}
        autoComplete="off"
      />
    );

  return (
    <Form
      form={form}
      aria-label={t('onboarding.company.title')}
      onSubmit={async (values) => {
        const registration = Object.fromEntries(
          Object.entries(values.registration).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && entry[1] !== '',
          ),
        );
        const numbers = JSON.stringify(registration);
        // Warn once for these numbers; a second press goes on.
        if (
          Object.keys(registration).length > 0 &&
          shared?.numbers !== numbers
        ) {
          const checked = await onboarding.checkRegistration({
            country: country.code,
            registration,
          });
          if (checked.shared.length > 0) {
            setShared({ found: checked.shared, numbers });
            return;
          }
        }
        await onSubmit({
          country: country.code,
          name: values.name,
          legalForm: values.legalForm,
          fiscalYearStartMonth: Number(values.fiscalYearStartMonth),
          ...(currency === undefined ? {} : { currency }),
          ...(Object.keys(registration).length > 0 ? { registration } : {}),
        });
      }}
    >
      <div className="flex flex-col gap-5">
        <FormTextField
          control={form.control}
          name="name"
          label={t('onboarding.company.name')}
          description={t('onboarding.company.nameHint')}
          isRequired
          autoComplete="organization"
          maxLength={NAME_MAX}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <CountrySelect
            countries={countries}
            selected={country.code}
            onSelect={onCountry}
          />
          <FormSelect
            control={form.control}
            name="legalForm"
            label={t('onboarding.company.legalForm')}
            placeholder={t('onboarding.company.choose')}
            isRequired
            options={country.business.legalForms.map((legalForm) => ({
              id: legalForm.key,
              label: inLanguage(legalForm.name, intl.locale),
            }))}
          />
        </div>
        <FormSelect
          control={form.control}
          name="fiscalYearStartMonth"
          label={t('onboarding.company.yearStarts')}
          description={t('onboarding.company.yearEnds', { month: end })}
          isRequired
          options={monthOptions}
        />
        {atStart.map((field) => fieldOf(field, true))}
        {currency !== undefined && (
          <p className="m-0 flex items-center gap-2.5 text-ink-muted">
            <Badge dot={false}>{currency}</Badge>
            {t('onboarding.company.currency', {
              currency:
                new Intl.DisplayNames([intl.locale], { type: 'currency' }).of(
                  currency,
                ) ?? currency,
            })}
          </p>
        )}
        {later.length > 0 && (
          <div className="flex flex-col gap-4">
            <div className="-ms-2.5 self-start">
              <Button
                variant="ghost"
                aria-expanded={more}
                aria-controls={moreId}
                onPress={() => setMore((open) => !open)}
              >
                {t(
                  more ? 'onboarding.company.fewer' : 'onboarding.company.more',
                )}
              </Button>
            </div>
            {/* Hidden, not removed: what was typed stays. */}
            <div id={moreId} hidden={!more} className="flex flex-col gap-5">
              <p className="m-0 text-ink-muted">
                {t('onboarding.company.moreHint')}
              </p>
              {later.map((field) => fieldOf(field, false))}
            </div>
          </div>
        )}
        {shared !== null && (
          <Banner
            tone="warning"
            title={t('onboarding.company.sharedTitle')}
            announce
          >
            <ul className="m-0 ps-5">
              {shared.found.map((each) => {
                const field = country.business.registrationFields.find(
                  (one) => one.key === each.field,
                );
                return (
                  <li key={`${each.field}:${each.businessId}`}>
                    {t('onboarding.company.sharedLine', {
                      field: field === undefined ? each.field : label(field),
                      business: each.businessName,
                    })}
                  </li>
                );
              })}
            </ul>
            <p className="m-0 mt-2">{t('onboarding.company.sharedBody')}</p>
          </Banner>
        )}
        <FormProblem control={form.control} />
        <div className="flex justify-end border-t border-border pt-5">
          <SubmitButton control={form.control} size="lg">
            {t(
              shared === null
                ? 'onboarding.continue'
                : 'onboarding.company.continueAnyway',
            )}
          </SubmitButton>
        </div>
      </div>
    </Form>
  );
}

function CountrySelect({
  countries,
  selected,
  onSelect,
}: {
  readonly countries: readonly CountrySetup[];
  readonly selected: string;
  readonly onSelect: (code: string) => void;
}) {
  const intl = useIntl();
  // Outside the form: changing it starts the form again.
  return (
    <Select
      label={intl.formatMessage({ id: 'onboarding.company.country' })}
      description={intl.formatMessage({ id: 'onboarding.company.countryHint' })}
      options={countries.map((country) => ({
        id: country.code,
        label: inLanguage(country.name, intl.locale),
      }))}
      selectedId={selected}
      onSelect={(id) => {
        if (id !== null && id !== selected) onSelect(id);
      }}
    />
  );
}
