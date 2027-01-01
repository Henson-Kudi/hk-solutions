import { useMemo, useRef, useState, type Ref } from 'react';
import { useIntl } from 'react-intl';
import {
  Autocomplete,
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  Header,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  SearchField,
  TextField as AriaTextField,
  useFilter,
  type Key,
} from 'react-aria-components';
import { cx } from '../lib/cx';
import {
  phoneCountries,
  readPhone,
  showPhone,
  type CountryCode,
  type PhoneCountry,
} from '../lib/phone';
import { FieldHint, FieldLabel, FieldProblem } from './field';
import { Flag } from './flag';
import { CheckIcon, ChevronDownIcon } from './icons';

export interface PhoneFieldProps {
  readonly label: string;
  /** E.164 ("+237671234567"), as far as typed; "" for none. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Where the picker starts when the value names no country: the app's choice. */
  readonly defaultCountry?: CountryCode;
  /** Shown first in the picker: the countries the app serves. */
  readonly preferredCountries?: readonly CountryCode[];
  readonly description?: string;
  /** What is wrong and how to fix it. Marks the field invalid. */
  readonly error?: string;
  readonly isRequired?: boolean;
  readonly isDisabled?: boolean;
  readonly autoFocus?: boolean;
  readonly name?: string;
  readonly onBlur?: () => void;
  /** The number's text box, for a form that moves focus to a wrong field. */
  readonly inputRef?: Ref<HTMLInputElement>;
}

const SIDE =
  'border border-border-control bg-surface outline-none group-data-invalid:border-danger data-disabled:opacity-45';

/**
 * A phone number: its country, picked from a list with flags, beside the
 * number, written as the country writes it while it is typed (ADR 0129).
 * The form gets E.164, checked as core checks it (phoneProblem).
 *
 * A number pasted with its "+" moves the picker to its country. The whole
 * field reads left to right in every language; its label and error follow
 * the page.
 */
export function PhoneField({
  label,
  value,
  onChange,
  defaultCountry,
  preferredCountries = [],
  description,
  error,
  isRequired,
  isDisabled,
  autoFocus,
  name,
  onBlur,
  inputRef,
}: PhoneFieldProps) {
  const intl = useIntl();
  const [typed, setTyped] = useState(() => showPhone(value, defaultCountry));
  const given = useRef(value);
  const numberBox = useRef<HTMLInputElement | null>(null);

  // A value set from outside (a reset, a saved contact) starts the field again.
  let shown = typed;
  if (value !== given.current && value !== typed.value) {
    shown = showPhone(value, typed.country ?? defaultCountry);
    given.current = value;
    setTyped(shown);
  }

  const countries = useMemo(() => phoneCountries(intl.locale), [intl.locale]);
  const byCode = useMemo(
    () => new Map(countries.map((country) => [country.code, country])),
    [countries],
  );
  const current =
    shown.country === undefined ? undefined : byCode.get(shown.country);

  const emit = (next: ReturnType<typeof readPhone>) => {
    setTyped(next);
    given.current = next.value;
    onChange(next.value);
  };

  const choose = (code: CountryCode) => {
    emit(readPhone(shown.display, code));
    numberBox.current?.focus();
  };

  const setBoxRef = (element: HTMLInputElement | null) => {
    numberBox.current = element;
    if (typeof inputRef === 'function') inputRef(element);
    else if (inputRef) inputRef.current = element;
  };

  return (
    <AriaTextField
      value={shown.display}
      onChange={(text) => emit(readPhone(text, shown.country))}
      onBlur={onBlur}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={error !== undefined}
      autoFocus={autoFocus}
      name={name}
      className="group flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <div dir="ltr" className="flex min-w-0">
        <CountryPicker
          countries={countries}
          preferred={preferredCountries
            .map((code) => byCode.get(code))
            .filter((country) => country !== undefined)}
          current={current}
          onChoose={choose}
          isDisabled={isDisabled}
        />
        <Input
          ref={setBoxRef}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          className={cx(
            SIDE,
            'h-9 w-full min-w-0 rounded-e-sm px-3 font-sans text-body text-ink tabular-nums placeholder:text-ink-subtle',
            'data-hovered:border-ink-muted data-focused:relative data-focused:border-focus-ring data-focused:outline-2 data-focused:outline-focus-ring',
          )}
        />
      </div>
      <FieldHint>{description}</FieldHint>
      <FieldProblem>{error}</FieldProblem>
    </AriaTextField>
  );
}

function CountryPicker({
  countries,
  preferred,
  current,
  onChoose,
  isDisabled,
}: {
  readonly countries: readonly PhoneCountry[];
  readonly preferred: readonly PhoneCountry[];
  readonly current: PhoneCountry | undefined;
  readonly onChoose: (code: CountryCode) => void;
  readonly isDisabled?: boolean;
}) {
  const intl = useIntl();
  const { contains } = useFilter({ sensitivity: 'base' });
  const [open, setOpen] = useState(false);
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);

  const pick = (key: Key) => {
    setOpen(false);
    onChoose(String(key).replace(/^preferred-/, '') as CountryCode);
  };

  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <AriaButton
        isDisabled={isDisabled}
        aria-label={
          current === undefined
            ? t('ds.phone.country')
            : t('ds.phone.countryButton', {
                name: current.name,
                code: current.callingCode,
              })
        }
        className={cx(
          SIDE,
          '-me-px flex h-9 shrink-0 cursor-default items-center gap-1.5 rounded-s-sm bg-surface-sunken ps-2.5 pe-2 text-body text-ink',
          'data-hovered:border-ink-muted data-pressed:bg-surface data-focus-visible:relative data-focus-visible:border-focus-ring data-focus-visible:outline-2 data-focus-visible:outline-focus-ring',
        )}
      >
        {current === undefined ? (
          <span className="text-ink-subtle">{t('ds.phone.country')}</span>
        ) : (
          <>
            <Flag country={current.code} />
            <span className="tabular-nums">+{current.callingCode}</span>
          </>
        )}
        <ChevronDownIcon className="size-3.5 text-ink-muted" />
      </AriaButton>
      <Popover
        placement="bottom start"
        className="w-72 rounded-sm border border-border bg-surface-raised shadow-2 outline-none data-entering:animate-pop-in"
      >
        <Dialog
          aria-label={t('ds.phone.chooseCountry')}
          className="flex max-h-80 flex-col outline-none"
        >
          <Autocomplete filter={contains}>
            <SearchField
              aria-label={t('ds.phone.search')}
              autoFocus
              className="border-b border-border p-2"
            >
              <Input
                placeholder={t('ds.phone.search')}
                className="h-8 w-full rounded-xs border border-border-control bg-surface px-2.5 text-body text-ink outline-none placeholder:text-ink-subtle data-focused:border-focus-ring data-focused:outline-2 data-focused:outline-focus-ring [&::-webkit-search-cancel-button]:hidden"
              />
            </SearchField>
            <ListBox
              aria-label={t('ds.phone.chooseCountry')}
              onAction={pick}
              renderEmptyState={() => (
                <p className="m-0 px-3 py-2 text-body text-ink-subtle">
                  {t('ds.phone.noMatches')}
                </p>
              )}
              className="min-h-0 flex-1 overflow-auto p-1 outline-none"
            >
              {preferred.length > 0 && (
                <ListBoxSection>
                  <Header className="px-3 pt-1.5 pb-1 text-caption text-ink-subtle">
                    {t('ds.phone.suggested')}
                  </Header>
                  {preferred.map((country) => (
                    <CountryOption
                      key={`preferred-${country.code}`}
                      id={`preferred-${country.code}`}
                      country={country}
                      isCurrent={country.code === current?.code}
                    />
                  ))}
                </ListBoxSection>
              )}
              <ListBoxSection>
                {preferred.length > 0 && (
                  <Header className="px-3 pt-2.5 pb-1 text-caption text-ink-subtle">
                    {t('ds.phone.all')}
                  </Header>
                )}
                {countries.map((country) => (
                  <CountryOption
                    key={country.code}
                    id={country.code}
                    country={country}
                    isCurrent={country.code === current?.code}
                  />
                ))}
              </ListBoxSection>
            </ListBox>
          </Autocomplete>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function CountryOption({
  id,
  country,
  isCurrent,
}: {
  readonly id: string;
  readonly country: PhoneCountry;
  readonly isCurrent: boolean;
}) {
  return (
    <ListBoxItem
      id={id}
      // Found by its name, its letters or its code: "cam", "CM", "237".
      textValue={`${country.name} ${country.code} +${country.callingCode} ${country.callingCode}`}
      className="flex cursor-default items-center gap-2.5 rounded-xs px-3 py-2 text-body text-ink outline-none data-focused:bg-brand-subtle"
    >
      <Flag country={country.code} />
      <span
        className={cx('min-w-0 flex-1 truncate', isCurrent && 'font-semibold')}
      >
        {country.name}
      </span>
      <span dir="ltr" className="text-ink-muted tabular-nums">
        +{country.callingCode}
      </span>
      <CheckIcon
        className={cx(
          'size-4 shrink-0 text-brand-ink',
          !isCurrent && 'invisible',
        )}
      />
    </ListBoxItem>
  );
}
