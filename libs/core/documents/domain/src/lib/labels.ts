import type { Locale } from '@hk/platform/universal';

/**
 * The words printed on documents, per language.
 *
 * Like the message wording in core/identity, they live here until the
 * shared i18n catalogue exists (client/i18n, plan phase 4). Arabic is
 * shown in English until a speaker writes it.
 */

export const LABEL_KEYS = [
  'sales.invoice',
  'sales.credit_note',
  'sales.receipt',
  'sales.quote',
  'sales.order',
  'purchases.order',
  'purchases.bill',
  'document',
  'number',
  'provisionalNumber',
  'notNumberedYet',
  'issuedOn',
  'dueOn',
  'suppliedOn',
  'billTo',
  'description',
  'quantity',
  'unitPrice',
  'discount',
  'tax',
  'amount',
  'taxSummary',
  'taxBase',
  'netTotal',
  'taxTotal',
  'grossTotal',
  'paid',
  'balanceDue',
  'notes',
  'paymentInstructions',
  'currency',
  'voided',
  'draft',
  'sample',
  'sampleNote',
  'sampleCustomer',
  'sampleGoods',
  'sampleService',
] as const;

export type LabelKey = (typeof LABEL_KEYS)[number];

const LABELS: Record<'en' | 'fr', Record<LabelKey, string>> = {
  en: {
    'sales.invoice': 'Invoice',
    'sales.credit_note': 'Credit note',
    'sales.receipt': 'Receipt',
    'sales.quote': 'Quote',
    'sales.order': 'Sales order',
    'purchases.order': 'Purchase order',
    'purchases.bill': 'Bill',
    document: 'Document',
    number: 'No.',
    provisionalNumber: 'Provisional no.',
    notNumberedYet: 'Number given when issued',
    issuedOn: 'Date',
    dueOn: 'Due date',
    suppliedOn: 'Date of supply',
    billTo: 'Bill to',
    description: 'Description',
    quantity: 'Qty',
    unitPrice: 'Unit price',
    discount: 'Discount',
    tax: 'Tax',
    amount: 'Amount',
    taxSummary: 'Tax summary',
    taxBase: 'Taxable amount',
    netTotal: 'Total excluding tax',
    taxTotal: 'Total tax',
    grossTotal: 'Total including tax',
    paid: 'Paid',
    balanceDue: 'Balance due',
    notes: 'Notes',
    paymentInstructions: 'How to pay',
    currency: 'Currency',
    voided: 'VOIDED',
    draft: 'DRAFT',
    sample: 'SAMPLE',
    sampleNote:
      'A sample of how your documents look. It is not an invoice or a receipt, and is worth nothing.',
    sampleCustomer: 'A customer',
    sampleGoods: 'Goods sold',
    sampleService: 'A service',
  },
  fr: {
    'sales.invoice': 'Facture',
    'sales.credit_note': 'Avoir',
    'sales.receipt': 'Reçu',
    'sales.quote': 'Devis',
    'sales.order': 'Bon de commande client',
    'purchases.order': 'Bon de commande',
    'purchases.bill': 'Facture fournisseur',
    document: 'Document',
    number: 'N°',
    provisionalNumber: 'N° provisoire',
    notNumberedYet: 'Numéro attribué à l’émission',
    issuedOn: 'Date',
    dueOn: 'Échéance',
    suppliedOn: 'Date de livraison',
    billTo: 'Facturé à',
    description: 'Désignation',
    quantity: 'Qté',
    unitPrice: 'Prix unitaire',
    discount: 'Remise',
    tax: 'Taxe',
    amount: 'Montant',
    taxSummary: 'Récapitulatif des taxes',
    taxBase: 'Base imposable',
    netTotal: 'Total hors taxes',
    taxTotal: 'Total des taxes',
    grossTotal: 'Total toutes taxes comprises',
    paid: 'Payé',
    balanceDue: 'Reste à payer',
    notes: 'Notes',
    paymentInstructions: 'Modalités de paiement',
    currency: 'Devise',
    voided: 'ANNULÉ',
    draft: 'BROUILLON',
    sample: 'SPÉCIMEN',
    sampleNote:
      'Un exemple de la présentation de vos documents. Ce n’est ni une facture ni un reçu, et il n’a aucune valeur.',
    sampleCustomer: 'Un client',
    sampleGoods: 'Marchandises vendues',
    sampleService: 'Une prestation',
  },
};

export const labelOf = (key: LabelKey, locale: Locale): string =>
  LABELS[locale === 'fr' ? 'fr' : 'en'][key];

/** The title of a document type HK knows, else "Document". */
export const titleOf = (documentType: string, locale: Locale): string =>
  (LABEL_KEYS as readonly string[]).includes(documentType)
    ? labelOf(documentType as LabelKey, locale)
    : labelOf('document', locale);
