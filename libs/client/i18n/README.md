# @hk/client/i18n

Languages, messages and money formatting for the client apps (ADR 0129).

- `I18nProvider` gives components the messages of a locale's language (react-intl).
- `defineCatalogs` types a lib's messages so French cannot leave an id out; Arabic is a scaffold
  that falls back to English.
- `checkCatalogs` finds ids a language lacks or does not know, messages that are not ICU, and
  translations whose arguments differ from the English.
- `formatAmount` formats a decimal string as money, never through a JS number.
- `applyLocale` sets `lang` and `dir` on the document root.
