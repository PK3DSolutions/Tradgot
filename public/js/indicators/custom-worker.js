/**
 * Web Worker executing user-defined indicator scripts.
 *
 * Isolation: the worker has no DOM access, network APIs are removed from its scope and
 * shadowed inside the script, the main thread terminates it on timeout, and the
 * page's Content-Security-Policy restricts connections to the app's own origin.
 * This is hardening, NOT a security sandbox – only run scripts you trust.
 */
import { runScript } from './script-runtime.js';

const send = self.postMessage.bind(self);
for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker']) {
  try {
    Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false });
  } catch {
    /* not configurable in this browser – still shadowed inside the script */
  }
}

self.onmessage = (e) => {
  const { code, cols, inputs } = e.data ?? {};
  try {
    send({ ok: true, result: runScript(String(code ?? ''), cols, inputs) });
  } catch (err) {
    send({ ok: false, error: `${err?.name ?? 'Error'}: ${err?.message ?? String(err)}` });
  }
};
