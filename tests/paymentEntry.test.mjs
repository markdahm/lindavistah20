// Tests for src/lib/paymentEntry.ts — the rule behind POST /api/payments.
//
// Run with `npm test` (node --test). Node runs the .ts source directly by stripping types.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { parsePayments, toPayments } = await import('../src/lib/paymentEntry.ts');

const TODAY = '2026-12-01';
const PROPS = [
  { id: 'dahm', name: 'Dahm' },
  { id: 'vdn', name: 'Vandeneynde' },
  { id: 'patin', name: 'Patin' },
  { id: 'alosi', name: 'Alosi' },
];
const ALOSI = { household: 'Alosi', receivedDate: '2026-11-09', amount: 118, notes: 'Bank deposit 2026-11-09 (auto-added)' };
const VDN = { household: 'Vandeneynde', receivedDate: '2026-11-12', amount: 614.05, notes: '' };

test('resolves the household and keeps the row', () => {
  const r = parsePayments([ALOSI, VDN], PROPS, [], TODAY);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].propertyId, 'alosi');
  assert.equal(r.entries[1].amount, 614.05);
  assert.deepEqual(r.entries[0].warnings, []);
});

test('household name ignores case and spaces', () => {
  const r = parsePayments([{ ...ALOSI, household: '  alosi ' }], PROPS, [], TODAY);
  assert.equal(r.entries[0].household, 'Alosi');
});

test('an unknown household is refused', () => {
  const r = parsePayments([{ ...ALOSI, household: 'Transfer' }], PROPS, [], TODAY);
  assert.equal(r.entries.length, 0);
  assert.match(r.errors[0], /row 1: household "Transfer" is not one of/);
});

test('bad dates and amounts are refused', () => {
  const r = parsePayments(
    [{ ...ALOSI, receivedDate: '2026-02-30' }, { ...ALOSI, amount: 0 }, { ...ALOSI, amount: '118' }],
    PROPS, [], TODAY);
  assert.equal(r.entries.length, 0);
  assert.equal(r.errors.length, 3);
});

test('a payment already held is refused', () => {
  const existing = [{ id: 'x', propertyId: 'alosi', receivedDate: '2026-11-09', amount: 118.0, notes: '' }];
  const r = parsePayments([ALOSI], PROPS, existing, TODAY);
  assert.equal(r.entries.length, 0);
  assert.match(r.errors[0], /already recorded/);
});

test('same amount on another day or for another household is not a duplicate', () => {
  const existing = [
    { id: 'a', propertyId: 'alosi', receivedDate: '2026-10-09', amount: 118, notes: '' },
    { id: 'b', propertyId: 'dahm', receivedDate: '2026-11-09', amount: 118, notes: '' },
  ];
  assert.equal(parsePayments([ALOSI], PROPS, existing, TODAY).entries.length, 1);
});

test('the same row twice in one batch is refused', () => {
  const r = parsePayments([ALOSI, ALOSI], PROPS, [], TODAY);
  assert.match(r.errors[0], /appears twice/);
});

test('large and future payments carry warnings', () => {
  const r = parsePayments([{ ...VDN, amount: 2000 }, { ...ALOSI, receivedDate: '2026-12-05' }], PROPS, [], TODAY);
  assert.match(r.entries[0].warnings[0], /larger than any payment/);
  assert.match(r.entries[1].warnings[0], /future/);
});

test('a non-array or empty body is refused', () => {
  assert.match(parsePayments(undefined, PROPS, [], TODAY).errors[0], /must be an array/);
  assert.match(parsePayments([], PROPS, [], TODAY).errors[0], /empty/);
});

test('toPayments builds app records with fresh ids', () => {
  let n = 0;
  const out = toPayments(parsePayments([ALOSI, VDN], PROPS, [], TODAY).entries, () => `id${++n}`);
  assert.deepEqual(out[0], { id: 'id1', propertyId: 'alosi', amount: 118, receivedDate: '2026-11-09', notes: ALOSI.notes });
  assert.equal(out[1].id, 'id2');
});
