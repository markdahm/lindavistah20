import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { readStore, writeStore, StoreUnavailableError } from '@/lib/store';
import { parseExpenses, toExpenses } from '@/lib/expenseEntry';
// Type-only: a plain import of an interface is a run-time SyntaxError wherever the types
// are stripped rather than compiled, which is how the route's own tests load this file.
import type { ResolvedExpense } from '@/lib/expenseEntry';

// POST /api/expenses — append company expenses without replacing the document.
//
// Body:
//   expenses   required, array of { category, paidDate, amount, notes? }
//              category is one of PG&E, Property Tax, Water Tax, Repairs, Other
//              paidDate is YYYY-MM-DD, amount is dollars
//   dryRun     optional, true returns the preview and writes nothing
//
// Built for the Water Readings skill, which reads Mark's Ledger each month and sends the
// Linda Vista account's money-out rows. Refuses an expense already on the same date for
// the same amount, so running the sync twice adds nothing the second time.
//
// /api/data replaces the whole document; this route never does. Prefer it.

function today(): string {
  return new Date().toISOString().split('T')[0];
}

function preview(entries: ResolvedExpense[]) {
  return entries.map((e) => ({
    category: e.category,
    paidDate: e.paidDate,
    amount: e.amount,
    notes: e.notes,
    warnings: e.warnings,
  }));
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Body must be JSON.' }, { status: 400 });
  }

  const b = (body ?? {}) as Record<string, unknown>;
  const dryRun = b.dryRun === true;

  let data;
  try {
    data = await readStore();
  } catch (e) {
    const detail = e instanceof StoreUnavailableError ? e.detail : 'Unknown error';
    console.error('expenses: could not read store:', detail);
    return NextResponse.json(
      { ok: false, error: 'Data store unavailable', details: detail },
      { status: 503 }
    );
  }

  // Documents written before October 2026 have no expenses key.
  const parsed = parseExpenses(b.expenses, data.expenses ?? [], today());

  if (parsed.errors.length > 0) {
    return NextResponse.json({ ok: false, errors: parsed.errors }, { status: 400 });
  }

  const total = parsed.entries.reduce((sum, e) => sum + e.amount, 0);

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      wouldAdd: parsed.entries.length,
      total: Math.round(total * 100) / 100,
      entries: preview(parsed.entries),
    });
  }

  // Re-read and re-check immediately before writing, so an expense added since the first
  // read is caught rather than overwritten.
  let fresh;
  try {
    fresh = await readStore();
  } catch (e) {
    const detail = e instanceof StoreUnavailableError ? e.detail : 'Unknown error';
    return NextResponse.json(
      { ok: false, error: 'Data store unavailable', details: detail },
      { status: 503 }
    );
  }

  const recheck = parseExpenses(b.expenses, fresh.expenses ?? [], today());
  if (recheck.errors.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        error: 'The data changed while this request was in flight.',
        errors: recheck.errors,
      },
      { status: 409 }
    );
  }

  const additions = toExpenses(recheck.entries, randomUUID);

  try {
    await writeStore({ ...fresh, expenses: [...(fresh.expenses ?? []), ...additions] });
  } catch (e) {
    const detail = e instanceof Error ? e.message : 'Unknown error';
    console.error('expenses: write failed:', detail);
    return NextResponse.json(
      { ok: false, error: 'Failed to save', details: detail },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    added: additions.length,
    total: Math.round(total * 100) / 100,
    totalExpenses: (fresh.expenses ?? []).length + additions.length,
    entries: preview(recheck.entries),
  });
}
