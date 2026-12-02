// Tests for src/lib/invoiceNotes.ts — the note on one month's invoice.
// Run with `npm test`. invoiceNotes.ts has only a type import, so Node loads it directly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { noteFor, setNote, setNoteForAll, notesThatWouldChange, escapeHtml } from '../src/lib/invoiceNotes.ts';

const P = 'patin', D = 'dahm', A = 'alosi';

test('a note belongs to one household and one period', () => {
  const notes = setNote([], P, '2026-11', 'Meter replaced');
  assert.equal(noteFor(notes, P, '2026-11'), 'Meter replaced');
  assert.equal(noteFor(notes, P, '2026-10'), '');
  assert.equal(noteFor(notes, D, '2026-11'), '');
});

test('a missing list reads as no notes', () => {
  assert.equal(noteFor(undefined, P, '2026-11'), '');
});

test('setting a note again replaces it, blank removes it', () => {
  let notes = setNote([], P, '2026-11', 'one');
  notes = setNote(notes, P, '2026-11', '  two  ');
  assert.deepEqual(notes, [{ propertyId: P, billingPeriod: '2026-11', text: 'two' }]);
  assert.deepEqual(setNote(notes, P, '2026-11', '   '), []);
});

test('copy to all sets every household for that period and touches no other month', () => {
  const start = setNote([], D, '2026-10', 'October only');
  const notes = setNoteForAll(start, [P, D, A], '2026-11', 'Rates change in January');
  for (const id of [P, D, A]) assert.equal(noteFor(notes, id, '2026-11'), 'Rates change in January');
  assert.equal(noteFor(notes, D, '2026-10'), 'October only');
});

test('names the other notes a copy would overwrite', () => {
  let notes = setNote([], P, '2026-11', 'shared');
  notes = setNote(notes, D, '2026-11', 'Dahm only');
  assert.deepEqual(notesThatWouldChange(notes, [P, D, A], '2026-11', 'shared'), [D]);
});

test('a note cannot inject HTML into the print window', () => {
  assert.equal(escapeHtml('<b>"Tom" & Jerry\'s</b>'), '&lt;b&gt;&quot;Tom&quot; &amp; Jerry&#39;s&lt;/b&gt;');
});

test('the printed invoice includes the escaped note', () => {
  const page = readFileSync(new URL('../src/app/bills/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /escapeHtml\(note\.trim\(\)\)/);
});
