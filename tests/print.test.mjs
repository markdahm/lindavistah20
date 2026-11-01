// Tests for src/lib/print.ts — how a printed invoice sits on the paper — and for the
// Invoices page's use of it.
//
// 1 November 2026: invoices printed with 0.25 in of paper at the sides and as little as
// 0.15 in at the top (the page margin was 0). Mark wants 1 inch on every side. These tests pin
// the stylesheet; the printed result was measured from real PDFs the same day (1.00 in left,
// right and top on every page, one page per invoice, no Chrome header or footer).
//
// Run with `npm test`. print.ts has no imports, so Node loads it directly by stripping types.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MARGIN_BOXES, PRINT_STYLES, printDocument } from '../src/lib/print.ts';

/** The text between two markers, after checking both are there and in order. */
function between(text, start, end) {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a + 1);
  assert.ok(a !== -1, `missing ${start}`);
  assert.ok(b !== -1 && b > a, `missing ${end} after ${start}`);
  return text.slice(a, b);
}

/** A source file with its comments removed, so a test reads code and not prose about it. */
function code(file) {
  return readFileSync(new URL(file, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('the page is US Letter with a 1-inch margin, and nothing sets another page margin', () => {
  const page = between(PRINT_STYLES, '@page', 'body {');
  assert.match(page, /size:\s*letter;/);
  const margins = page.match(/margin[a-z-]*\s*:[^;]*;/g) ?? [];
  assert.deepEqual(margins, ['margin: 1in;']);
});

test('all 16 page margin boxes are empty, so Chrome prints no header or footer of its own', () => {
  const css21 = [
    'top-left-corner', 'top-left', 'top-center', 'top-right', 'top-right-corner',
    'right-top', 'right-middle', 'right-bottom',
    'bottom-right-corner', 'bottom-right', 'bottom-center', 'bottom-left', 'bottom-left-corner',
    'left-bottom', 'left-middle', 'left-top',
  ];
  assert.deepEqual([...MARGIN_BOXES].sort(), [...css21].sort());
  const page = between(PRINT_STYLES, '@page', 'body {');
  for (const box of css21) assert.ok(page.includes(`@${box} { content: ""; }`), `@${box} is not empty`);
  const inside = page.slice(page.indexOf('{') + 1);
  assert.equal((inside.match(/@[a-z-]+ \{/g) ?? []).length, 16);
});

test('nothing inside the page adds white space of its own', () => {
  const body = between(PRINT_STYLES, 'body {', '}');
  assert.match(body, /margin:\s*0;/);
  assert.doesNotMatch(body, /padding/);
  const invoice = between(PRINT_STYLES, '.invoice + .invoice {', '}');
  assert.doesNotMatch(invoice, /padding|margin/);
});

test('every invoice after the first starts a new page, and nothing breaks after the last', () => {
  assert.match(between(PRINT_STYLES, '.invoice + .invoice {', '}'), /break-before:\s*page;/);
  assert.doesNotMatch(PRINT_STYLES, /break-after/);
});

test('printDocument puts the title, the stylesheet and the invoices into one document', () => {
  const doc = printDocument('Invoice - Dahm', '<div class="invoice">hello</div>');
  assert.ok(doc.startsWith('<!DOCTYPE html>'));
  assert.ok(doc.includes('<title>Invoice - Dahm</title>'));
  assert.ok(doc.includes(`<style>${PRINT_STYLES}</style>`));
  assert.ok(doc.includes('<body><div class="invoice">hello</div></body>'));
});

test('both Print buttons build their window from printDocument, and the page sets no paper layout itself', () => {
  const page = code('../src/app/bills/page.tsx');
  const one = between(page, 'const handlePrint = ', 'const handlePrintAll = ');
  const all = between(page, 'const handlePrintAll = ', 'const handleDownloadAll = ');
  assert.match(one, /printWindow\.document\.write\(\s*printDocument\(/);
  assert.match(all, /printWindow\.document\.write\(\s*printDocument\(/);
  assert.doesNotMatch(page, /@page|page-break|<style>|<!DOCTYPE/i);
});

test('the invoice wrapper carries the class and no padding of its own', () => {
  const page = code('../src/app/bills/page.tsx');
  const html = between(page, 'const generateInvoiceHTML = ', 'const handlePrint = ');
  assert.equal((html.match(/<div class="invoice">/g) ?? []).length, 1);
  const wrapperAt = html.indexOf('<div class="invoice">');
  const firstReturn = html.indexOf('return `');
  assert.ok(firstReturn !== -1 && wrapperAt > firstReturn, 'the invoice wrapper is not the outer element');
  assert.equal(html.slice(firstReturn + 'return `'.length, wrapperAt).trim(), '');
});
