// Notes printed on an invoice. Invoices are computed from readings and payments every time
// the page opens, so a note cannot live on the invoice: it lives in its own list, keyed by
// household and billing period, and belongs to that one month's invoice only.

import type { InvoiceNote } from './types';

/** The note on one household's invoice for one period, or '' if there is none. */
export function noteFor(
  notes: InvoiceNote[] | undefined,
  propertyId: string,
  billingPeriod: string
): string {
  return (notes ?? []).find((n) => n.propertyId === propertyId && n.billingPeriod === billingPeriod)?.text ?? '';
}

/** The list with one invoice's note set. A blank note removes the entry. */
export function setNote(
  notes: InvoiceNote[] | undefined,
  propertyId: string,
  billingPeriod: string,
  text: string
): InvoiceNote[] {
  const rest = (notes ?? []).filter((n) => !(n.propertyId === propertyId && n.billingPeriod === billingPeriod));
  const trimmed = text.trim();
  return trimmed ? [...rest, { propertyId, billingPeriod, text: trimmed }] : rest;
}

/** The list with the same note on every listed household's invoice for the period. */
export function setNoteForAll(
  notes: InvoiceNote[] | undefined,
  propertyIds: string[],
  billingPeriod: string,
  text: string
): InvoiceNote[] {
  return propertyIds.reduce((list, id) => setNote(list, id, billingPeriod, text), notes ?? []);
}

/** Households among `propertyIds` whose note for the period differs from `text` and is not blank. */
export function notesThatWouldChange(
  notes: InvoiceNote[] | undefined,
  propertyIds: string[],
  billingPeriod: string,
  text: string
): string[] {
  const trimmed = text.trim();
  return propertyIds.filter((id) => {
    const current = noteFor(notes, id, billingPeriod);
    return current !== '' && current !== trimmed;
  });
}

/** A note made safe to put into the print window's HTML. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
