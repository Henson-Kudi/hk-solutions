import {
  TYPE,
  parse,
  type MessageFormatElement,
} from '@formatjs/icu-messageformat-parser';
import { LANGUAGES, SOURCE_LANGUAGE, type Language } from './locales';

/** Message id → ICU message. Ids are namespaced: "common.cancel". */
export type Catalog = Readonly<Record<string, string>>;

/**
 * One lib's messages in every language. The source is written first; a
 * complete language must have every one of its ids (the compiler checks
 * that), a scaffold only some.
 */
export interface Catalogs<Source extends Catalog = Catalog> {
  readonly en: Source;
  readonly fr: Readonly<Record<keyof Source, string>>;
  readonly ar: Readonly<Partial<Record<keyof Source, string>>>;
}

/** Builds a lib's catalogs, typed so French cannot leave an id out. */
export function defineCatalogs<Source extends Catalog>(
  catalogs: Catalogs<Source>,
): Catalogs<Source> {
  return catalogs;
}

/**
 * Puts the catalogs of several libs together for an app. An id given by
 * two libs is a mistake: one would hide the other.
 */
export function mergeCatalogs(...parts: readonly Catalogs[]): Catalogs {
  const merged: Record<Language, Record<string, string>> = {
    en: {},
    fr: {},
    ar: {},
  };
  for (const part of parts) {
    for (const id of Object.keys(part.en)) {
      if (id in merged.en) {
        throw new Error(`Message id given twice: ${id}`);
      }
    }
    for (const language of Object.keys(merged) as Language[]) {
      Object.assign(merged[language], part[language]);
    }
  }
  return merged as Catalogs;
}

/**
 * The messages to show in a language: its own, with the source's in the
 * gaps a scaffold still has.
 */
export function messagesFor(catalogs: Catalogs, language: Language): Catalog {
  if (language === SOURCE_LANGUAGE) return catalogs.en;
  return { ...catalogs.en, ...stripUndefined(catalogs[language]) };
}

const stripUndefined = (
  catalog: Readonly<Record<string, string | undefined>>,
) =>
  Object.fromEntries(
    Object.entries(catalog).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

export type CatalogProblem =
  | {
      readonly language: Language;
      readonly id: string;
      readonly kind: 'missing';
    }
  | {
      readonly language: Language;
      readonly id: string;
      readonly kind: 'unknown_id';
    }
  | {
      readonly language: Language;
      readonly id: string;
      readonly kind: 'not_icu';
      readonly detail: string;
    }
  | {
      readonly language: Language;
      readonly id: string;
      readonly kind: 'arguments_differ';
      readonly expected: readonly string[];
      readonly found: readonly string[];
    };

/**
 * What is wrong with a set of catalogs, empty when nothing is: an id a
 * complete language lacks, an id the source does not have, a message
 * that is not valid ICU, or a translation whose arguments ({name},
 * {count, plural, …}, <b>…</b>) are not the source's. A translation that
 * drops {amount} would show a sentence without its number.
 */
export function checkCatalogs(catalogs: Catalogs): CatalogProblem[] {
  const problems: CatalogProblem[] = [];
  const source = catalogs.en;
  const sourceArguments = new Map<string, readonly string[]>();
  for (const [id, message] of Object.entries(source)) {
    const read = argumentsOf(message);
    if (typeof read === 'string') {
      problems.push({ language: 'en', id, kind: 'not_icu', detail: read });
    } else {
      sourceArguments.set(id, read);
    }
  }
  for (const language of Object.keys(LANGUAGES) as Language[]) {
    if (language === SOURCE_LANGUAGE) continue;
    const translated: Readonly<Record<string, string | undefined>> =
      catalogs[language];
    for (const id of Object.keys(source)) {
      if (translated[id] === undefined && LANGUAGES[language].complete) {
        problems.push({ language, id, kind: 'missing' });
      }
    }
    for (const [id, message] of Object.entries(translated)) {
      if (message === undefined) continue;
      if (!(id in source)) {
        problems.push({ language, id, kind: 'unknown_id' });
        continue;
      }
      const read = argumentsOf(message);
      if (typeof read === 'string') {
        problems.push({ language, id, kind: 'not_icu', detail: read });
        continue;
      }
      const expected = sourceArguments.get(id);
      if (expected !== undefined && !sameList(expected, read)) {
        problems.push({
          language,
          id,
          kind: 'arguments_differ',
          expected,
          found: read,
        });
      }
    }
  }
  return problems;
}

/** The sorted argument and tag names of a message, or why it is not ICU. */
function argumentsOf(message: string): readonly string[] | string {
  let elements: MessageFormatElement[];
  try {
    elements = parse(message);
  } catch (error) {
    return error instanceof Error ? error.message : 'unreadable';
  }
  const names = new Set<string>();
  collect(elements, names);
  return [...names].sort();
}

function collect(elements: readonly MessageFormatElement[], into: Set<string>) {
  for (const element of elements) {
    switch (element.type) {
      case TYPE.argument:
      case TYPE.number:
      case TYPE.date:
      case TYPE.time:
        into.add(element.value);
        break;
      case TYPE.select:
      case TYPE.plural:
        into.add(element.value);
        for (const option of Object.values(element.options)) {
          collect(option.value, into);
        }
        break;
      case TYPE.tag:
        into.add(`<${element.value}>`);
        collect(element.children, into);
        break;
      default:
        break;
    }
  }
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((each, index) => each === b[index]);
