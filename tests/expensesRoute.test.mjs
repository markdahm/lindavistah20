// Tests for src/app/api/expenses/route.ts — the handler itself, not just its rule.
//
// The lib has its own tests; this file covers the seam between the lib and the route: the
// body parsing, dryRun writing nothing, the re-read before the write, and what each
// failure returns. A wiring file with no logic is exactly where a missing import or a
// wrong status code hides.
//
// '@/lib/store' is redirected to tests/stubs/store.mjs, so no server and no blob are
// involved and a test can make a read or a write fail on demand.

import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const STUB = new URL('./stubs/store.mjs', import.meta.url).href;
const SRC = new URL('../src/', import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/store') return nextResolve(STUB, context);
    // Next ships this as an extensioned file; plain Node will not add the .js itself.
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const candidate = new URL(specifier.slice(2) + '.ts', SRC);
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
    if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const candidate = new URL(specifier + '.ts', context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const store = await import('./stubs/store.mjs');
const { POST } = await import('../src/app/api/expenses/route.ts');

const PGE = { category: 'PG&E', paidDate: '2026-10-09', amount: 89.02, notes: 'PG&E' };
const REPAIR = { category: 'Repairs', paidDate: '2026-08-10', amount: 2300, notes: 'Plumbing' };

function doc(expenses, rest = {}) {
  return { properties: [], readings: [], payments: [], invoices: [], neighbors: [],
           settings: {}, expenses, ...rest };
}

function post(body) {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
  if (typeof body === 'string') init.body = body;
  else init.body = JSON.stringify(body);
  return POST(new Request('http://localhost/api/expenses', init));
}

async function json(res) {
  return { status: res.status, body: await res.json() };
}

test('adds the expenses and leaves everything else alone', async () => {
  store.__reset(doc([], { payments: [{ id: 'p1' }], readings: [{ id: 'r1' }] }));
  const { status, body } = await json(await post({ expenses: [PGE, REPAIR] }));
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.added, 2);
  assert.equal(body.total, 2389.02);
  assert.equal(body.totalExpenses, 2);

  const written = store.__state().writes.at(-1);
  assert.equal(written.expenses.length, 2);
  assert.equal(written.payments.length, 1, 'payments must be untouched');
  assert.equal(written.readings.length, 1, 'readings must be untouched');
  assert.equal(new Set(written.expenses.map((e) => e.id)).size, 2, 'ids must be unique');
  assert.equal(written.expenses[0].amount, 89.02);
});

test('appends to expenses that are already there', async () => {
  store.__reset(doc([{ id: 'old', category: 'PG&E', paidDate: '2026-07-01', amount: 50, notes: '' }]));
  const { body } = await json(await post({ expenses: [PGE] }));
  assert.equal(body.added, 1);
  assert.equal(body.totalExpenses, 2);
  assert.equal(store.__state().writes.at(-1).expenses[0].id, 'old', 'the old one stays first');
});

test('a document with no expenses key is handled', async () => {
  const d = doc([]);
  delete d.expenses;
  store.__reset(d);
  const { status, body } = await json(await post({ expenses: [PGE] }));
  assert.equal(status, 200);
  assert.equal(body.added, 1);
});

test('dryRun returns the preview and writes nothing', async () => {
  store.__reset(doc([]));
  const { status, body } = await json(await post({ expenses: [PGE, REPAIR], dryRun: true }));
  assert.equal(status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.wouldAdd, 2);
  assert.equal(body.total, 2389.02);
  assert.equal(body.entries.length, 2);
  assert.equal(store.__state().writes.length, 0, 'dryRun must not write');
});

test('a duplicate is refused with 400 and nothing is written', async () => {
  store.__reset(doc([{ id: 'x', category: 'PG&E', paidDate: '2026-10-09', amount: 89.02, notes: '' }]));
  const { status, body } = await json(await post({ expenses: [PGE] }));
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.match(body.errors[0], /already recorded/);
  assert.equal(store.__state().writes.length, 0);
});

test('a bad body is refused with 400', async () => {
  store.__reset(doc([]));
  assert.equal((await json(await post('not json'))).status, 400);
  assert.equal((await json(await post({}))).status, 400);
  assert.equal((await json(await post({ expenses: [] }))).status, 400);
  assert.equal(store.__state().writes.length, 0);
});

test('an unreadable store is 503, never an empty document', async () => {
  store.__reset(doc([]));
  store.__state().readFails = 'Data blob not found.';
  const { status, body } = await json(await post({ expenses: [PGE] }));
  assert.equal(status, 503);
  assert.match(body.details, /blob not found/);
  assert.equal(store.__state().writes.length, 0);
});

test('an expense added between the two reads is caught with 409', async () => {
  store.__reset(doc([]));
  // The second read is the one taken immediately before the write.
  store.__state().beforeRead = (n) => {
    if (n === 2) {
      store.__state().doc.expenses.push({
        id: 'sneaked', category: 'PG&E', paidDate: '2026-10-09', amount: 89.02, notes: '',
      });
    }
  };
  const { status, body } = await json(await post({ expenses: [PGE] }));
  assert.equal(status, 409);
  assert.match(body.error, /changed while this request was in flight/);
  assert.equal(store.__state().writes.length, 0, 'must not overwrite the other change');
});

test('a failed write is reported as 500, not as success', async () => {
  store.__reset(doc([]));
  store.__state().writeFails = 'blob put failed';
  const { status, body } = await json(await post({ expenses: [PGE] }));
  assert.equal(status, 500);
  assert.equal(body.ok, false);
  assert.match(body.details, /blob put failed/);
});

test('running the same request twice adds nothing the second time', async () => {
  store.__reset(doc([]));
  const first = await json(await post({ expenses: [PGE, REPAIR] }));
  assert.equal(first.body.added, 2);
  const second = await json(await post({ expenses: [PGE, REPAIR] }));
  assert.equal(second.status, 400);
  assert.equal(store.__state().doc.expenses.length, 2, 'still two, not four');
});
