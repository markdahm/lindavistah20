// Does the app's password turn up anywhere a browser can read it?
//
//   node tools/password-check.mjs [base-url]        (default https://lindavistah20.vercel.app)
//
// Why it exists (1 December 2026): Claude's browser withholds every read of a page that holds
// a value someone typed into a password box. After Mark signed in, every read of /quick-entry
// was withheld, though the password never reaches the browser (it is compared in
// /api/auth/login against the server-only APP_PASSWORD, and the cookie is a signed expiry,
// not the password). That leaves the password matching text the pages already show. This
// check finds where.
//
// It asks for the password at a hidden prompt (or reads one line from a pipe), signs in
// through /api/auth/login, and then looks for the password, as typed and ignoring case, in:
//   1. what the server sends: every page's HTML, every /_next/static file those pages load
//      (followed through the scripts too), /api/data, /api/auth/config, the login response;
//   2. every page as headless Chrome draws it: the visible text, every attribute, every
//      form field's value, once the page has loaded its data.
// It never prints the password or the text around a hit, only where the hit is: a file, a
// page, or a path into the data such as properties[1].name.
//
// Only GET requests after the one sign-in. Nothing is written. Exit 0 when nothing matches,
// 1 when something does, 2 when the check could not run.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.argv[2] ?? 'https://lindavistah20.vercel.app').replace(/\/$/, '');
const PAGES = ['/', '/quick-entry', '/bills', '/profitability', '/properties', '/settings'];
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEBUG_PORT = 9335;
const HARD_LIMIT_MS = 120_000;
const SESSION_COOKIE = 'lvw_session';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = [];

/** Record where the password turns up in `text`, if it does. */
function look(where, text, password) {
  if (typeof text !== 'string' || !text) return;
  if (text.includes(password)) hits.push(`${where} (exact)`);
  else if (text.toLowerCase().includes(password.toLowerCase())) hits.push(`${where} (ignoring case)`);
}

/** Every string in the data, keys included, with the path that reaches it. */
function lookInJson(where, value, password, path = '') {
  if (typeof value === 'string') return look(`${where} ${path || '(root)'}`, value, password);
  if (Array.isArray(value)) return value.forEach((v, i) => lookInJson(where, v, password, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      look(`${where} key ${p}`, k, password);
      lookInJson(where, v, password, p);
    }
  } else if (value !== null && value !== undefined) {
    look(`${where} ${path}`, String(value), password);
  }
}

async function readPassword() {
  if (!process.stdin.isTTY) {
    let piped = '';
    for await (const chunk of process.stdin) piped += chunk;
    return piped.split(/\r?\n/)[0];
  }
  process.stdout.write('Password (not shown): ');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let typed = '';
    const onData = (s) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(typed);
        }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(2); }
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
        else typed += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function signIn(password) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const body = await r.text();
  // The login response itself must not hand the password back, in its body or its headers.
  look('login response body', body, password);
  for (const [k, v] of r.headers) look(`login response header ${k}`, v, password);
  if (!r.ok) throw new Error(`sign-in refused (${r.status}): ${body.slice(0, 200)}`);
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith(SESSION_COOKIE + '='));
  if (!cookie) throw new Error('sign-in gave no session cookie');
  return cookie.split(';')[0].slice(SESSION_COOKIE.length + 1);
}

/** Layer 1: the bytes the server sends. */
async function checkServed(password, token) {
  const headers = { cookie: `${SESSION_COOKIE}=${token}` };
  const assets = new Set();
  const collectAssets = (text) => {
    for (const m of text.matchAll(/\/_next\/static\/[A-Za-z0-9_\-./~%]+?\.(?:js|css)/g)) assets.add(m[0]);
  };

  for (const page of ['/login', ...PAGES]) {
    const r = await fetch(BASE + page, { headers, redirect: 'manual' });
    if (page !== '/login' && r.status !== 200) throw new Error(`${page} answered ${r.status}; the session was not accepted`);
    const html = await r.text();
    look(`HTML of ${page}`, html, password);
    for (const [k, v] of r.headers) look(`header ${k} of ${page}`, v, password);
    collectAssets(html);
  }

  const seen = new Set();
  while (seen.size < assets.size) {
    for (const asset of [...assets]) {
      if (seen.has(asset)) continue;
      seen.add(asset);
      const r = await fetch(BASE + asset, { headers });
      if (!r.ok) { console.log(`  note: ${asset} answered ${r.status}`); continue; }
      const text = await r.text();
      look(asset, text, password);
      collectAssets(text);
    }
  }

  for (const api of ['/api/data', '/api/auth/config']) {
    const r = await fetch(BASE + api, { headers });
    if (!r.ok) throw new Error(`${api} answered ${r.status}`);
    const text = await r.text();
    lookInJson(api, JSON.parse(text), password);
    look(`${api} (raw)`, text, password);
  }
  return seen.size;
}

/** Layer 2: each page as a browser draws it, after it has loaded its data. */
async function checkRendered(password, token) {
  const profile = mkdtempSync(join(tmpdir(), 'lv-password-check-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`,
    '--window-size=1280,1600', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const killer = setTimeout(() => { console.error('HARD LIMIT: killing Chrome'); chrome.kill('SIGKILL'); process.exit(2); }, HARD_LIMIT_MS);
  let ws;
  try {
    let target;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find((t) => t.type === 'page'); }
      catch { /* not up yet */ }
    }
    if (!target) throw new Error('headless Chrome did not start');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let nextId = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
      const d = JSON.parse(String(m.data));
      const p = pending.get(d.id);
      if (p) { pending.delete(d.id); if (d.error) p.reject(new Error(d.error.message)); else p.resolve(d.result); }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
    });
    const js = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('the page threw: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
      return r.result.value;
    };

    await send('Page.enable');
    await send('Accessibility.enable');
    await send('Network.setCookie', {
      name: SESSION_COOKIE, value: token, url: BASE, httpOnly: true, sameSite: 'Lax', secure: BASE.startsWith('https:'),
    });

    for (const page of PAGES) {
      await send('Page.navigate', { url: BASE + page });
      // Settled: the URL is the page's own and the text has stopped changing for a second.
      let last = '', steady = 0;
      for (let i = 0; i < 40 && steady < 2; i++) {
        await sleep(500);
        const now = await js('document.readyState === "complete" ? location.pathname + "|" + document.body.innerText : ""').catch(() => '');
        steady = now && now === last ? steady + 1 : 0;
        last = now;
      }
      const path = await js('location.pathname');
      if (path !== page) throw new Error(`${page} landed on ${path}; not signed in`);
      const drawn = await js(`(() => {
        const attrs = [];
        for (const el of document.querySelectorAll('*'))
          for (const a of el.attributes) attrs.push(a.value);
        const fields = [...document.querySelectorAll('input, textarea, select')].map((f) => f.value);
        return { text: document.body.innerText, attrs: attrs.join('\\n'), fields: fields.join('\\n'), title: document.title };
      })()`);
      look(`${page} as drawn: visible text`, drawn.text, password);
      look(`${page} as drawn: an attribute`, drawn.attrs, password);
      look(`${page} as drawn: a form field`, drawn.fields, password);
      look(`${page} as drawn: the title`, drawn.title, password);
      // What an automated browser actually reads: the accessibility tree's names and values.
      const { nodes } = await send('Accessibility.getFullAXTree');
      const ax = nodes.flatMap((n) => [n.name?.value, n.value?.value, n.description?.value]).filter((v) => typeof v === 'string');
      look(`${page} as drawn: the accessibility tree`, ax.join('\n'), password);
    }
    return PAGES.length;
  } finally {
    clearTimeout(killer);
    try { ws?.close(); } catch {}
    chrome.kill('SIGKILL');
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
}

try {
  const password = await readPassword();
  if (!password) throw new Error('no password given');
  console.log(`Checking ${BASE}`);
  const token = await signIn(password);
  const files = await checkServed(password, token);
  console.log(`  served: ${PAGES.length + 1} pages, ${files} script and style files, /api/data, /api/auth/config`);
  const pages = await checkRendered(password, token);
  console.log(`  drawn: ${pages} pages in headless Chrome, text, attributes, fields, accessibility tree`);
  if (hits.length === 0) {
    console.log(`No hits. The password appears nowhere the app sends or draws (it is ${password.length} characters).`);
    process.exit(0);
  }
  console.log(`The password appears in ${hits.length} place${hits.length === 1 ? '' : 's'}:`);
  for (const h of [...new Set(hits)]) console.log(`  - ${h}`);
  console.log('Change APP_PASSWORD in Vercel to a random string that is in none of these, then redeploy.');
  process.exit(1);
} catch (e) {
  console.error(`Could not run the check: ${e.message}`);
  process.exit(2);
}
