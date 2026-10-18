// Stand-in for src/lib/store.ts, so tests can drive the real route file without a server
// or a blob. The route's own wiring is what these tests cover — the 2026-09-12 lesson:
// a module's tests cannot see the seam between the module and the handler that calls it.

export class StoreUnavailableError extends Error {
  constructor(detail) {
    super(detail);
    this.name = 'StoreUnavailableError';
    this.detail = detail;
  }
}

const state = {
  doc: null,
  /** Set to a message to make the next read throw. */
  readFails: null,
  /** Set to a message to make the write throw. */
  writeFails: null,
  writes: [],
  reads: 0,
  /** Called before each read, so a test can change the document mid-request. */
  beforeRead: null,
};

export function __reset(doc) {
  state.doc = doc;
  state.readFails = null;
  state.writeFails = null;
  state.writes = [];
  state.reads = 0;
  state.beforeRead = null;
}

export function __state() {
  return state;
}

export async function readStore() {
  state.reads += 1;
  if (state.beforeRead) state.beforeRead(state.reads);
  if (state.readFails) throw new StoreUnavailableError(state.readFails);
  return JSON.parse(JSON.stringify(state.doc));
}

export async function writeStore(data) {
  if (state.writeFails) throw new Error(state.writeFails);
  state.writes.push(JSON.parse(JSON.stringify(data)));
  state.doc = JSON.parse(JSON.stringify(data));
}
