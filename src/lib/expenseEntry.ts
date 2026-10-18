// Validation for appending company expenses from outside the app.
//
// The caller (the Water Readings skill, reading Mark's Ledger) sends rows already mapped to
// the app's own categories. This file decides whether each one may be added.
//
// Each row is checked by `validateExpense`, the SAME function the Add Expense form uses, so
// the API cannot accept something the screen would reject. What is added here is the part a
// single row cannot know: whether the document already holds it.
//
// That duplicate check is the guard that matters. A month's sync may run twice — a retry, a
// repeated skill run — and the second call must be refused rather than quietly doubling an
// expense. It is what makes this endpoint safe to call again.

// Type-only: types.ts exports no values, and a plain import would be a run-time
// SyntaxError once Node strips the types.
import type { Expense, ExpenseCategory } from './types';
import { validateExpense } from './profitability';

/** Bigger than any expense in four years of history (the largest is $3,957.59). */
const LARGE_AMOUNT = 5000;

export interface ResolvedExpense {
  category: ExpenseCategory;
  paidDate: string;
  amount: number;
  notes: string;
  warnings: string[];
}

export interface ExpenseParseResult {
  entries: ResolvedExpense[];
  errors: string[];
}

/** Cents, so two rows that differ only by floating-point noise count as the same. */
function cents(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * Check a batch of incoming expenses against what the document already holds.
 *
 * `today` is passed in rather than read from the clock so a test can pin it.
 */
export function parseExpenses(
  incoming: unknown,
  existing: Expense[],
  today: string
): ExpenseParseResult {
  if (!Array.isArray(incoming)) {
    return { entries: [], errors: ['`expenses` must be an array.'] };
  }
  if (incoming.length === 0) {
    return { entries: [], errors: ['`expenses` is empty — nothing to add.'] };
  }

  const errors: string[] = [];
  const entries: ResolvedExpense[] = [];

  // Same date and same amount means the same expense. Four years of history has no two
  // expenses sharing both, including the days carrying two Valley Water bills.
  const already = new Map<string, Expense>();
  for (const e of existing) already.set(`${e.paidDate}|${cents(e.amount)}`, e);

  const seenInBatch = new Set<string>();

  incoming.forEach((raw, i) => {
    const where = `row ${i + 1}`;
    const r = (raw ?? {}) as Record<string, unknown>;

    const category = typeof r.category === 'string' ? r.category.trim() : '';
    const paidDate = typeof r.paidDate === 'string' ? r.paidDate.trim() : '';
    const amount = typeof r.amount === 'number' ? r.amount : NaN;
    const notes = typeof r.notes === 'string' ? r.notes.trim() : '';

    // The form's own rule, so the two surfaces cannot disagree about what is valid.
    const problems = validateExpense({ category, paidDate, amount });
    if (problems.length > 0) {
      problems.forEach((p) => errors.push(`${where}: ${p}`));
      return;
    }

    const key = `${paidDate}|${cents(amount)}`;

    const clash = already.get(key);
    if (clash) {
      errors.push(
        `${where}: ${paidDate} for $${amount.toFixed(2)} is already recorded as ` +
        `${clash.category} — remove it first if you meant to replace it.`
      );
      return;
    }
    if (seenInBatch.has(key)) {
      errors.push(`${where}: ${paidDate} for $${amount.toFixed(2)} appears twice in this batch.`);
      return;
    }
    seenInBatch.add(key);

    const warnings: string[] = [];
    if (amount > LARGE_AMOUNT) {
      warnings.push(`$${amount.toFixed(2)} is larger than any expense on record — check it.`);
    }
    if (paidDate > today) {
      warnings.push(`paidDate ${paidDate} is in the future.`);
    }

    entries.push({
      category: category as ExpenseCategory,
      paidDate,
      amount: Math.round(amount * 100) / 100,
      notes,
      warnings,
    });
  });

  return { entries, errors };
}

/** Turn resolved rows into Expense records ready to append. */
export function toExpenses(entries: ResolvedExpense[], newId: () => string): Expense[] {
  return entries.map((e) => ({
    id: newId(),
    category: e.category,
    paidDate: e.paidDate,
    amount: e.amount,
    notes: e.notes,
  }));
}
