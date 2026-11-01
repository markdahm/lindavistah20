// Print the invoices to PDF the way Chrome would, and measure the paper's white margins.
//
//   node tools/print-check.mjs [out-dir]
//
// Start the local dev server first (preview_start "lindavistah20-dev", port 3001). The check
// signs itself in with a session made from the dev server's test SESSION_SECRET (taken from
// the environment, else from the OS root .claude/launch.json; never printed), opens the
// Invoices page on the newest month with readings, presses both Print buttons, and keeps the
// HTML each one hands to window.open instead of opening a print dialog. Each is printed with
// Page.printToPDF on US Letter, once plain and once with Chrome's headers and footers on.
// tools/pdf-margins.swift then measures every page from the paper's edge to the first ink.
//
// Passes when every page has at least 1 inch of white on all four sides, the single invoice
// is one page, and Print All gives exactly one page per invoice. Exit 0 pass, 1 fail.
// Only localhost is addressed. Chrome is killed after 150 seconds whatever happens.
// Written 1 November 2026, when the margin went from 0 to 1 inch (src/lib/print.ts).

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEBUG_PORT = 9334;
const BASE = 'http://localhost:3001';
const HARD_LIMIT_MS = 150_000;
const MIN_MARGIN_IN = 0.99;   // the measure works in hundredths of an inch
const LAUNCH_JSON = fileURLToPath(new URL('../../../.claude/launch.json', import.meta.url));
const MEASURE_SRC = fileURLToPath(new URL('./pdf-margins.swift', import.meta.url));

const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'lv-print-check-'));
mkdirSync(out, { recursive: true });

function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!existsSync(LAUNCH_JSON)) return null;
  return /SESSION_SECRET=(\S+)/.exec(readFileSync(LAUNCH_JSON, 'utf8'))?.[1] ?? null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (what, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${what}${detail ? ' — ' + detail : ''}`);
};

// What the Print buttons write into the window they open, kept instead of printed.
const CAPTURE = `
  window.__printed = [];
  window.open = function () {
    let buf = '';
    return {
      document: { write: s => { buf += s; }, close() {} },
      print: () => { window.__printed.push(buf); },
      focus() {}, close() {},
    };
  };`;

async function printInvoices() {
  const secret = sessionSecret();
  if (!secret) throw new Error(`no SESSION_SECRET in the environment or in ${LAUNCH_JSON}`);
  try { await fetch(BASE + '/login', { redirect: 'manual' }); }
  catch { throw new Error(`nothing is answering at ${BASE}; start the dev server first`); }
  const expiry = Date.now() + 60 * 60 * 1000;
  const token = `${expiry}.${createHmac('sha256', secret).update(String(expiry)).digest('hex')}`;

  const profile = join(out, 'chrome-profile');
  rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`,
    '--window-size=1280,1600', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const killer = setTimeout(() => { console.error('HARD LIMIT — killing Chrome'); chrome.kill('SIGKILL'); process.exit(3); }, HARD_LIMIT_MS);
  let ws;
  try {
    let target;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find(t => t.type === 'page'); }
      catch { /* not up yet */ }
    }
    if (!target) throw new Error('headless Chrome did not start');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 0;
    const pending = new Map();
    ws.onmessage = m => {
      const d = JSON.parse(String(m.data));
      const p = pending.get(d.id);
      if (p) { pending.delete(d.id); if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result); }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
    });
    const js = async expression => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('the page threw: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
      return r.result.value;
    };
    const waitFor = async (what, expr) => {
      for (let i = 0; i < 60; i++) { if (await js(expr).catch(() => false)) return; await sleep(500); }
      throw new Error(`timed out waiting for ${what}`);
    };

    await send('Page.enable');
    await send('Network.setCookie', { name: 'lvw_session', value: token, url: BASE, httpOnly: true, sameSite: 'Lax' });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });

    // The month chart's buttons are enabled only for months with readings; take the newest.
    await send('Page.navigate', { url: BASE + '/bills' });
    const months = `[...document.querySelectorAll('button')].filter(b => b.querySelector('span') && /^[A-Z][a-z]{2}$/.test(b.querySelector('span:last-child')?.textContent.trim() ?? ''))`;
    await waitFor('the month chart', `(${months}).some(b => !b.disabled)`);
    const path = await js('location.pathname');
    if (path !== '/bills') throw new Error(`not signed in: landed on ${path}`);
    const month = await js(`(() => { const b = (${months}).filter(b => !b.disabled).pop(); b.click(); return b.querySelector('span:last-child').textContent.trim(); })()`);
    const printBtn = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Print')`;
    const views = `[...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'View')`;
    await waitFor(`the ${month} invoices`, `!!(${printBtn}) && (${views}).length > 0`);
    const heading = await js(`[...document.querySelectorAll('h2')].map(h => h.textContent.trim()).join(' ')`);
    const invoices = await js(`(${views}).length`);
    await js(`(${printBtn}).click()`);
    await waitFor('the Print All window', 'window.__printed.length === 1');
    await js(`(${views})[0].click()`);
    await waitFor('the invoice detail', `[...document.querySelectorAll('h1')].some(h => h.textContent.trim() === 'Invoice Details') && !!(${printBtn})`);
    await js(`(${printBtn}).click()`);
    await waitFor('the single invoice window', 'window.__printed.length === 2');
    const [all, single] = await js('window.__printed');
    console.log(`printed: ${heading}, ${invoices} invoices listed`);

    const pdfs = [];
    for (const [name, html, pages] of [['single', single, 1], ['all', all, invoices]]) {
      const file = join(out, `${name}.html`);
      writeFileSync(file, html);
      await send('Page.navigate', { url: 'file://' + file });
      await waitFor(`${name}.html to load`, `document.readyState === 'complete'`);
      for (const headers of [false, true]) {
        const r = await send('Page.printToPDF', { paperWidth: 8.5, paperHeight: 11, preferCSSPageSize: true, printBackground: false, displayHeaderFooter: headers });
        const pdf = join(out, `${name}${headers ? '-headers' : ''}.pdf`);
        writeFileSync(pdf, Buffer.from(r.data, 'base64'));
        pdfs.push({ pdf, pages, label: `${name === 'single' ? 'one invoice' : 'Print All'}${headers ? ', headers and footers on' : ''}` });
      }
    }
    return pdfs;
  } finally {
    clearTimeout(killer);
    try { ws?.close(); } catch { /* closing anyway */ }
    chrome.kill('SIGTERM');
    await sleep(1000);
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  }
}

try {
  const pdfs = await printInvoices();
  const measure = join(out, 'pdf-margins');
  execFileSync('swiftc', ['-O', MEASURE_SRC, '-o', measure], { stdio: 'inherit' });
  for (const { pdf, pages, label } of pdfs) {
    const report = execFileSync(measure, [pdf, pdf.replace(/\.pdf$/, '')]).toString();
    const rows = [...report.matchAll(/page (\d+): ([\d.]+) x ([\d.]+) in, (?:BLANK|white space\s+left ([\d.]+)\s+top ([\d.]+)\s+right ([\d.]+)\s+bottom ([\d.]+))/g)];
    check(`${label}: ${pages} page(s)`, rows.length === pages, `${rows.length} printed`);
    for (const [, n, w, h, ...sides] of rows) {
      const inches = sides.map(Number);
      const blank = sides.every(s => s === undefined);
      const ok = !blank && w === '8.50' && h === '11.00' && inches.every(x => x >= MIN_MARGIN_IN);
      check(`${label}, page ${n}: Letter, at least 1 in on every side`, ok,
        blank ? 'BLANK page' : `${w} x ${h} in; left ${sides[0]} top ${sides[1]} right ${sides[2]} bottom ${sides[3]}`);
    }
  }
} catch (err) {
  check('the run', false, err instanceof Error ? err.message : String(err));
}
console.log(`${results.filter(Boolean).length} of ${results.length} passed; PDFs and page pictures in ${out}`);
process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
