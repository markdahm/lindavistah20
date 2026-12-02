// Validation for appending household payments from outside the app.
//
// The caller (the Water Readings skill's payment check) sends bank deposits that clearly
// belong to one household and are missing from the app. Which deposits qualify is decided
// on the Mac, in water-company/tools/payment-match.mjs. This file decides only whether each
// row may be added: a real household, a real date, a positive amount, and not already here.
//
// The duplicate check is the guard that matters, as for expenses: a repeat run must be
// refused rather than doubling a payment, which would be a wrong balance and a wrong bill.

// Type-only: types.ts exports no values, and a plain import would be a run-time
// SyntaxError once Node strips the types.
import type { Payment, Property } from './types';

/** Above any single payment in the app's history (the largest is $1,000.00). */
const LARGE_AMOUNT = 1500;

export interface ResolvedPayment {
  propertyId: string;
  household: string;
  receivedDate: string;
  amount: number;
  notes: string;
  warnings: string[];
}

export interface PaymentParseResult {
  entries: ResolvedPayment[];
  errors: string[];
}

function cents(amount: number): number {
  return Math.round(amount * 100);
}

function isDateString(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Check a batch of incoming payments against the households and the payments already held.
 *
 * Rows name the household by its name as the app shows it (Dahm, Patin, Alosi,
 * Vandeneynde), case and surrounding spaces ignored. `today` is passed in so a test can
 * pin it.
 */
export function parsePayments(
  incoming: unknown,
  properties: Property[],
  existing: Payment[],
  today: string
): PaymentParseResult {
  if (!Array.isArray(incoming)) {
    return { entries: [], errors: ['`payments` must be an array.'] };
  }
  if (incoming.length === 0) {
    return { entries: [], errors: ['`payments` is empty — nothing to add.'] };
  }

  const byName = new Map(properties.map((p) => [p.name.trim().toLowerCase(), p]));
  const nameOf = new Map(properties.map((p) => [p.id, p.name]));

  // Same household, same date, same amount means the same payment.
  const already = new Map<string, Payment>();
  for (const p of existing) already.set(`${p.propertyId}|${p.receivedDate}|${cents(p.amount)}`, p);

  const errors: string[] = [];
  const entries: ResolvedPayment[] = [];
  const seenInBatch = new Set<string>();

  incoming.forEach((raw, i) => {
    const where = `row ${i + 1}`;
    const r = (raw ?? {}) as Record<string, unknown>;

    const household = typeof r.household === 'string' ? r.household.trim() : '';
    const receivedDate = typeof r.receivedDate === 'string' ? r.receivedDate.trim() : '';
    const amount = typeof r.amount === 'number' ? r.amount : NaN;
    const notes = typeof r.notes === 'string' ? r.notes.trim() : '';

    const problems: string[] = [];
    const property = byName.get(household.toLowerCase());
    if (!property) {
      problems.push(`household "${household}" is not one of ${properties.map((p) => p.name).join(', ')}.`);
    }
    if (!isDateString(receivedDate)) problems.push('receivedDate must be a real date (YYYY-MM-DD).');
    if (!Number.isFinite(amount) || amount <= 0) problems.push('amount must be more than zero.');
    if (problems.length > 0 || !property) {
      problems.forEach((p) => errors.push(`${where}: ${p}`));
      return;
    }

    const key = `${property.id}|${receivedDate}|${cents(amount)}`;
    if (already.has(key)) {
      errors.push(
        `${where}: ${nameOf.get(property.id)} ${receivedDate} for $${amount.toFixed(2)} is already recorded — ` +
        `remove it first if you meant to replace it.`
      );
      return;
    }
    if (seenInBatch.has(key)) {
      errors.push(`${where}: ${property.name} ${receivedDate} for $${amount.toFixed(2)} appears twice in this batch.`);
      return;
    }
    seenInBatch.add(key);

    const warnings: string[] = [];
    if (amount > LARGE_AMOUNT) warnings.push(`$${amount.toFixed(2)} is larger than any payment on record — check it.`);
    if (receivedDate > today) warnings.push(`receivedDate ${receivedDate} is in the future.`);

    entries.push({
      propertyId: property.id,
      household: property.name,
      receivedDate,
      amount: Math.round(amount * 100) / 100,
      notes,
      warnings,
    });
  });

  return { entries, errors };
}

/** Turn resolved rows into Payment records ready to append. */
export function toPayments(entries: ResolvedPayment[], newId: () => string): Payment[] {
  return entries.map((e) => ({
    id: newId(),
    propertyId: e.propertyId,
    amount: e.amount,
    receivedDate: e.receivedDate,
    notes: e.notes,
  }));
}
