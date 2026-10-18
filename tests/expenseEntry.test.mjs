// Tests for src/lib/expenseEntry.ts — the rule behind POST /api/expenses.
//
// Run with `npm test` (node --test). Node runs the .ts source directly by stripping types;
// the one thing it cannot do is resolve `./profitability` without an extension, so the
// resolve hook below adds `.ts` to extensionless relative imports.

import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const candidate = new URL(specifier + '.ts', context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { parseExpenses, toExpenses } = await import('../src/lib/expenseEntry.ts');

const TODAY = '2026-10-18';

/** Two rows shaped like the real Ledger sync. */
const PGE = { category: 'PG&E', paidDate: '2026-10-09', amount: 89.02, notes: 'Pacific Gas & Electric' };
const REPAIR = { category: 'Repairs', paidDate: '2026-08-10', amount: 2300.0, notes: "Jake's Plumbing" };

const existing = (rows) =>
  rows.map((r, i) => ({ id: `e${i}`, notes: '', ...r }));

test('accepts a clean batch and keeps the values', () => {
  const r = parseExpenses([PGE, REPAIR], [], TODAY);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].category, 'PG&E');
  assert.equal(r.entries[0].paidDate, '2026-10-09');
  assert.equal(r.entries[0].amount, 89.02);
  assert.equal(r.entries[0].notes, 'Pacific Gas & Electric');
  assert.deepEqual(r.entries[0].warnings, []);
});

test('refuses an expense already on that date for that amount', () => {
  const have = existing([{ category: 'PG&E', paidDate: '2026-10-09', amount: 89.02 }]);
  const r = parseExpenses([PGE], have, TODAY);
  assert.equal(r.entries.length, 0);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /already recorded as PG&E/);
});

test('running the same sync twice adds nothing the second time', () => {
  const first = parseExpenses([PGE, REPAIR], [], TODAY);
  const saved = toExpenses(first.entries, (() => { let n = 0; return () => `id${n++}`; })());
  const second = parseExpenses([PGE, REPAIR], saved, TODAY);
  assert.equal(second.entries.length, 0);
  assert.equal(second.errors.length, 2);
});

test('refuses the same expense twice inside one batch', () => {
  const r = parseExpenses([PGE, { ...PGE }], [], TODAY);
  assert.equal(r.entries.length, 1);
  assert.match(r.errors[0], /appears twice in this batch/);
});

test('same date but a different amount is a different expense', () => {
  // 18 Aug 2022 really did carry two Valley Water bills.
  const a = { category: 'Water Tax', paidDate: '2022-08-18', amount: 218.56 };
  const b = { category: 'Water Tax', paidDate: '2022-08-18', amount: 153.68 };
  const r = parseExpenses([a, b], [], TODAY);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 2);
});

test('matches an existing amount through floating-point noise', () => {
  const have = existing([{ category: 'PG&E', paidDate: '2026-10-09', amount: 0.1 + 0.2 }]);
  const r = parseExpenses([{ category: 'PG&E', paidDate: '2026-10-09', amount: 0.3 }], have, TODAY);
  assert.equal(r.entries.length, 0, 'should be seen as the same expense');
});

test('refuses a category the chart cannot stack', () => {
  const r = parseExpenses([{ ...PGE, category: 'Electricity' }], [], TODAY);
  assert.equal(r.entries.length, 0);
  assert.match(r.errors[0], /Category must be one of/);
});

test('refuses a date that is not real', () => {
  for (const bad of ['2026-02-30', '09/10/2026', '2026-13-01', '']) {
    const r = parseExpenses([{ ...PGE, paidDate: bad }], [], TODAY);
    assert.equal(r.entries.length, 0, `${bad} should be refused`);
    assert.match(r.errors[0], /real date/);
  }
});

test('refuses an amount that is zero, negative or missing', () => {
  for (const bad of [0, -89.02, NaN, undefined, '89.02']) {
    const r = parseExpenses([{ ...PGE, amount: bad }], [], TODAY);
    assert.equal(r.entries.length, 0, `${bad} should be refused`);
    assert.match(r.errors[0], /more than zero/);
  }
});

test('refuses a body that is not a non-empty array', () => {
  assert.match(parseExpenses(undefined, [], TODAY).errors[0], /must be an array/);
  assert.match(parseExpenses({}, [], TODAY).errors[0], /must be an array/);
  assert.match(parseExpenses([], [], TODAY).errors[0], /nothing to add/);
});

test('warns about an amount larger than anything on record', () => {
  const r = parseExpenses([{ ...REPAIR, amount: 9000 }], [], TODAY);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 1, 'a warning must not refuse the row');
  assert.match(r.entries[0].warnings[0], /larger than any expense on record/);
});

test('warns about a date in the future', () => {
  const r = parseExpenses([{ ...PGE, paidDate: '2027-01-01' }], [], TODAY);
  assert.deepEqual(r.errors, []);
  assert.match(r.entries[0].warnings[0], /in the future/);
});

test('one bad row does not stop the good ones', () => {
  const r = parseExpenses([PGE, { ...REPAIR, category: 'Nope' }], [], TODAY);
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].category, 'PG&E');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /row 2/);
});

test('toExpenses gives every row its own id and keeps the fields', () => {
  const r = parseExpenses([PGE, REPAIR], [], TODAY);
  let n = 0;
  const out = toExpenses(r.entries, () => `id${n++}`);
  assert.equal(out.length, 2);
  assert.equal(new Set(out.map((e) => e.id)).size, 2);
  assert.deepEqual(out[0], {
    id: 'id0',
    category: 'PG&E',
    paidDate: '2026-10-09',
    amount: 89.02,
    notes: 'Pacific Gas & Electric',
  });
});

test('the 125 real expenses are all refused as duplicates against themselves', () => {
  // The whole point of the sync: re-sending history must add nothing.
  const rows = [
    { category: 'PG&E', paidDate: '2026-09-09', amount: 84.91 },
    { category: 'PG&E', paidDate: '2026-09-23', amount: 113.92 },
    { category: 'Repairs', paidDate: '2026-08-05', amount: 2033.14 },
  ];
  const r = parseExpenses(rows, existing(rows), TODAY);
  assert.equal(r.entries.length, 0);
  assert.equal(r.errors.length, 3);
});
