import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { readStore, writeStore, StoreUnavailableError } from '@/lib/store';
import { parsePayments, toPayments } from '@/lib/paymentEntry';
// Type-only: a plain import of an interface is a run-time SyntaxError wherever the types
// are stripped rather than compiled, which is how the route's own tests load this file.
import type { ResolvedPayment } from '@/lib/paymentEntry';

// POST /api/payments — append household payments without replacing the document.
//
// Body:
//   payments   required, array of { household, receivedDate, amount, notes? }
//              household is the name the app shows (Dahm, Patin, Alosi, Vandeneynde)
//              receivedDate is YYYY-MM-DD, amount is dollars
//   dryRun     optional, true returns the preview and writes nothing
//
// Built for the Water Readings skill's payment check, which adds bank deposits that
// clearly belong to one household and are missing here (Mark's decision, 2026-12-01).
// Refuses a payment already held for the same household, date and amount, so running the
// check twice adds nothing the second time.
//
// /api/data replaces the whole document; this route never does. Prefer it.

function today(): string {
  return new Date().toISOString().split('T')[0];
}

function preview(entries: ResolvedPayment[]) {
  return entries.map((e) => ({
    household: e.household,
    receivedDate: e.receivedDate,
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
    console.error('payments: could not read store:', detail);
    return NextResponse.json(
      { ok: false, error: 'Data store unavailable', details: detail },
      { status: 503 }
    );
  }

  const parsed = parsePayments(b.payments, data.properties ?? [], data.payments ?? [], today());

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

  // Re-read and re-check immediately before writing, so a payment added since the first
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

  const recheck = parsePayments(b.payments, fresh.properties ?? [], fresh.payments ?? [], today());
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

  const additions = toPayments(recheck.entries, randomUUID);

  try {
    await writeStore({ ...fresh, payments: [...(fresh.payments ?? []), ...additions] });
  } catch (e) {
    const detail = e instanceof Error ? e.message : 'Unknown error';
    console.error('payments: write failed:', detail);
    return NextResponse.json(
      { ok: false, error: 'Failed to save', details: detail },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    added: additions.length,
    total: Math.round(total * 100) / 100,
    totalPayments: (fresh.payments ?? []).length + additions.length,
    entries: preview(recheck.entries),
  });
}
