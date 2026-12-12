// Router latency/fallback smoke harness. Deterministic against in-process mock servers;
// the same chain logic can hit real GET endpoints with --live.
import http from 'node:http';

/** Start a mock endpoint. behavior: { mode: 'ok'|'status'|'hang'|'slow'|'reset', status?, delay_ms? } */
export function startMock(behavior = { mode: 'ok' }) {
  const state = { hits: 0 };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    state.hits++;
    const { mode = 'ok', status = 200, delay_ms = 0 } = behavior;
    if (mode === 'hang') return; // never answer
    if (mode === 'reset') return req.socket.destroy();
    const send = () => {
      res.writeHead(mode === 'status' ? status : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: mode !== 'status' || status < 400 }));
    };
    if (mode === 'slow' || delay_ms) setTimeout(send, delay_ms);
    else send();
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/`,
        state,
        close: () =>
          new Promise((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      });
    });
  });
}

async function probe(url, { timeoutMs, method = 'GET', fetchImpl = fetch }) {
  const t0 = performance.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { method, signal: ac.signal, redirect: 'manual' });
    await res.arrayBuffer().catch(() => {});
    return { url, status: res.status, ms: Math.round(performance.now() - t0), error: null };
  } catch (e) {
    return { url, status: null, ms: Math.round(performance.now() - t0), error: ac.signal.aborted ? 'timeout' : e.cause?.code || e.message };
  } finally {
    clearTimeout(timer);
  }
}

/** Try each target in order until one answers 2xx (or the accepted statuses). */
export async function tryChain(targets, { timeoutMs = 1000, accept = (s) => s >= 200 && s < 300, fetchImpl } = {}) {
  const t0 = performance.now();
  const attempts = [];
  for (let i = 0; i < targets.length; i++) {
    const a = await probe(targets[i].url, { timeoutMs, fetchImpl });
    attempts.push({ name: targets[i].name, ...a });
    if (a.status !== null && accept(a.status)) {
      return { used: targets[i].name, index: i, attempts, total_ms: Math.round(performance.now() - t0) };
    }
  }
  return { used: null, index: -1, attempts, total_ms: Math.round(performance.now() - t0) };
}
