import {
  err,
  localizedText,
  ok,
  type LocalizedText,
  type Result,
} from '@hk/platform/universal';
import type { AttributeDisplay } from './attributes';
import { fieldInvalid } from './fields';

/**
 * The attributes a business starts with, by what it sells (ADR 0037,
 * decided by Henson): only those that fit, written in the business's
 * language. Onboarding asks what it sells (row 4.3); a kind not listed
 * starts with none.
 */

export const BUSINESS_KINDS = [
  'electronics',
  'clothing',
  'shoes',
  'pharmacy',
  'hardware',
  'other',
] as const;
export type BusinessKind = (typeof BUSINESS_KINDS)[number];

/** The languages a business keeps its catalog in. */
export const CATALOG_LANGUAGES = ['en', 'fr'] as const;
export type CatalogLanguage = (typeof CATALOG_LANGUAGES)[number];

interface SeedValue {
  value: LocalizedText;
  colour?: string;
}

interface SeedAttribute {
  name: LocalizedText;
  display: AttributeDisplay;
  values: readonly SeedValue[];
}

const same = (text: string): LocalizedText => localizedText(text, text);

const COLOUR: SeedAttribute = {
  name: localizedText('Colour', 'Couleur'),
  display: 'SWATCHES',
  values: [
    { value: localizedText('Black', 'Noir'), colour: '#000000' },
    { value: localizedText('White', 'Blanc'), colour: '#FFFFFF' },
    { value: localizedText('Grey', 'Gris'), colour: '#808080' },
    { value: localizedText('Red', 'Rouge'), colour: '#D32F2F' },
    { value: localizedText('Blue', 'Bleu'), colour: '#1976D2' },
    { value: localizedText('Green', 'Vert'), colour: '#388E3C' },
    { value: localizedText('Gold', 'Or'), colour: '#C9A227' },
    { value: localizedText('Pink', 'Rose'), colour: '#E91E63' },
  ],
};

const gigabytes = (sizes: readonly number[]): SeedValue[] =>
  sizes.map((size) => ({ value: localizedText(`${size} GB`, `${size} Go`) }));

const SEEDS: Readonly<Record<BusinessKind, readonly SeedAttribute[]>> = {
  electronics: [
    COLOUR,
    {
      name: localizedText('Storage', 'Stockage'),
      display: 'CHIPS',
      values: gigabytes([64, 128, 256, 512]),
    },
    {
      name: same('RAM'),
      display: 'CHIPS',
      values: gigabytes([2, 3, 4, 6, 8, 12, 16]),
    },
  ],
  clothing: [
    {
      name: localizedText('Size', 'Taille'),
      display: 'CHIPS',
      values: ['XS', 'S', 'M', 'L', 'XL', 'XXL'].map((size) => ({
        value: same(size),
      })),
    },
    COLOUR,
  ],
  shoes: [
    {
      name: localizedText('Shoe size', 'Pointure'),
      display: 'CHIPS',
      values: Array.from({ length: 11 }, (_, index) => ({
        value: same(String(36 + index)),
      })),
    },
    COLOUR,
  ],
  pharmacy: [
    { name: localizedText('Dosage', 'Dosage'), display: 'CHIPS', values: [] },
    {
      name: localizedText('Form', 'Forme'),
      display: 'DROPDOWN',
      values: [
        { value: localizedText('Tablet', 'Comprimé') },
        { value: localizedText('Syrup', 'Sirop') },
        { value: localizedText('Capsule', 'Gélule') },
        { value: localizedText('Injection', 'Injection') },
        { value: localizedText('Cream', 'Crème') },
      ],
    },
  ],
  hardware: [
    { name: localizedText('Size', 'Taille'), display: 'CHIPS', values: [] },
    {
      name: localizedText('Material', 'Matériau'),
      display: 'CHIPS',
      values: [],
    },
  ],
  other: [],
};

/** An attribute to create, in the business's language, with its values in order. */
export interface PlannedAttribute {
  name: string;
  display: AttributeDisplay;
  values: { value: string; colour: string | null }[];
}

/**
 * What a business of this kind starts with, in its language. Nothing when
 * it already has attributes: seeding never adds to a business's own.
 */
export const planAttributeSeed = (
  kind: unknown,
  language: unknown,
  hasAttributes: boolean,
): Result<PlannedAttribute[]> => {
  if (!BUSINESS_KINDS.includes(kind as BusinessKind)) {
    return err(fieldInvalid('kind', 'invalid'));
  }
  if (!CATALOG_LANGUAGES.includes(language as CatalogLanguage)) {
    return err(fieldInvalid('language', 'invalid'));
  }
  if (hasAttributes) return ok([]);
  const lang = language as CatalogLanguage;
  return ok(
    SEEDS[kind as BusinessKind].map((attribute) => ({
      name: attribute.name[lang],
      display: attribute.display,
      values: attribute.values.map((each) => ({
        value: each.value[lang],
        colour: each.colour ?? null,
      })),
    })),
  );
};
