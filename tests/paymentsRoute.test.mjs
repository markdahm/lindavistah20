// Tests for src/app/api/payments/route.ts — the handler itself, not just its rule.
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
const { POST } = await import('../src/app/api/payments/route.ts');

const PROPS = [{ id: 'dahm', name: 'Dahm' }, { id: 'alosi', name: 'Alosi' }];
const ALOSI = { household: 'Alosi', receivedDate: '2026-11-09', amount: 118, notes: 'Bank deposit 2026-11-09 (auto-added)' };
const DAHM = { household: 'Dahm', receivedDate: '2026-11-03', amount: 50, notes: '' };

function doc(payments, rest = {}) {
  return { properties: PROPS, readings: [], payments, invoices: [], neighbors: [],
           settings: {}, expenses: [], ...rest };
}

function post(body) {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
  init.body = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(new Request('http://localhost/api/payments', init));
}

async function json(res) {
  return { status: res.status, body: await res.json() };
}

test('adds the payments and leaves everything else alone', async () => {
  store.__reset(doc([{ id: 'old', propertyId: 'dahm', receivedDate: '2026-10-02', amount: 50, notes: '' }],
    { readings: [{ id: 'r1' }], expenses: [{ id: 'e1' }] }));
  const { status, body } = await json(await post({ payments: [ALOSI, DAHM] }));
  assert.equal(status, 200);
  assert.equal(body.added, 2);
  assert.equal(body.total, 168);
  assert.equal(body.totalPayments, 3);
  const written = store.__state().writes.at(-1);
  assert.equal(written.payments.length, 3);
  assert.equal(written.payments[0].id, 'old', 'the old one stays first');
  assert.equal(written.payments[1].propertyId, 'alosi');
  assert.equal(written.readings.length, 1, 'readings must be untouched');
  assert.equal(written.expenses.length, 1, 'expenses must be untouched');
});

test('dryRun returns the preview and writes nothing', async () => {
  store.__reset(doc([]));
  const { status, body } = await json(await post({ payments: [ALOSI], dryRun: true }));
  assert.equal(status, 200);
  assert.equal(body.dryRun, true);
  assert.equal(body.wouldAdd, 1);
  assert.equal(body.entries[0].household, 'Alosi');
  assert.equal(store.__state().writes.length, 0);
});

test('a duplicate is refused with 400 and nothing is written', async () => {
  store.__reset(doc([{ id: 'x', propertyId: 'alosi', receivedDate: '2026-11-09', amount: 118, notes: '' }]));
  const { status, body } = await json(await post({ payments: [ALOSI] }));
  assert.equal(status, 400);
  assert.match(body.errors[0], /already recorded/);
  assert.equal(store.__state().writes.length, 0);
});

test('a bad body is refused with 400', async () => {
  store.__reset(doc([]));
  assert.equal((await json(await post('not json'))).status, 400);
  assert.equal((await json(await post({}))).status, 400);
  assert.equal((await json(await post({ payments: [{ ...ALOSI, household: 'Transfer' }] }))).status, 400);
  assert.equal(store.__state().writes.length, 0);
});

test('an unreadable store is 503, never an empty document', async () => {
  store.__reset(doc([]));
  store.__state().readFails = 'Data blob not found.';
  const { status } = await json(await post({ payments: [ALOSI] }));
  assert.equal(status, 503);
  assert.equal(store.__state().writes.length, 0);
});

test('a payment added between the two reads is caught with 409', async () => {
  store.__reset(doc([]));
  store.__state().beforeRead = (n) => {
    if (n === 2) store.__state().doc.payments.push({ id: 's', propertyId: 'alosi', receivedDate: '2026-11-09', amount: 118, notes: '' });
  };
  const { status } = await json(await post({ payments: [ALOSI] }));
  assert.equal(status, 409);
  assert.equal(store.__state().writes.length, 0);
});

test('a failed write is reported as 500, not as success', async () => {
  store.__reset(doc([]));
  store.__state().writeFails = 'blob put failed';
  assert.equal((await json(await post({ payments: [ALOSI] }))).status, 500);
});

test('running the same request twice adds nothing the second time', async () => {
  store.__reset(doc([]));
  assert.equal((await json(await post({ payments: [ALOSI, DAHM] }))).body.added, 2);
  assert.equal((await json(await post({ payments: [ALOSI, DAHM] }))).status, 400);
  assert.equal(store.__state().doc.payments.length, 2, 'still two, not four');
});
