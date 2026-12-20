// net — fetch that honours HTTPS_PROXY / HTTP_PROXY / NO_PROXY (Node's own fetch ignores them before Node 24). Zero dependencies.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { Readable } from 'node:stream';

const env = (n) => process.env[n] || process.env[n.toLowerCase()] || '';
export const hasProxy = () => !!(env('HTTPS_PROXY') || env('HTTP_PROXY') || env('ALL_PROXY'));
const LOCAL = ['127.0.0.1', 'localhost'];
export function localNoProxy() { const cur = env('NO_PROXY').split(',').map((s) => s.trim()).filter(Boolean); return [...new Set([...cur, ...LOCAL])].join(','); }

export function proxyFor(url) {
  const u = new URL(url); const h = u.hostname.toLowerCase();
  if (LOCAL.includes(h) || h === '[::1]') return null;
  for (const raw of env('NO_PROXY').split(',')) {
    const r = raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\*?\./, ''); if (!r) continue;
    if (r === '*' || h === r || h.endsWith(`.${r}`)) return null;
  }
  const p = (u.protocol === 'https:' ? env('HTTPS_PROXY') : env('HTTP_PROXY')) || env('ALL_PROXY');
  if (!p) return null;
  try { const x = new URL(/^[a-z0-9]+:\/\//i.test(p) ? p : `http://${p}`); return x.protocol === 'http:' ? x : null; } catch { return null; }
}

export async function pfetch(url, init = {}) {
  const px = proxyFor(url); if (!px) return fetch(url, init);
  const u = new URL(url); const { method = 'GET', headers = {}, body, signal } = init;
  const auth = px.username ? { 'proxy-authorization': `Basic ${Buffer.from(`${decodeURIComponent(px.username)}:${decodeURIComponent(px.password)}`).toString('base64')}` } : {};
  const at = { host: px.hostname, port: px.port || 80, agent: false, signal };
  const h = { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) };
  let req;
  if (u.protocol === 'https:') {
    const target = `${u.hostname}:${u.port || 443}`;
    const socket = await new Promise((ok, no) => {
      const c = http.request({ ...at, method: 'CONNECT', path: target, headers: { host: target, ...auth } });
      c.on('connect', (r, s) => (r.statusCode === 200 ? ok(s) : (s.destroy(), no(new Error(`proxy refused the connection (HTTP ${r.statusCode})`))))); c.on('error', no); c.end();
    });
    req = https.request(u, { method, headers: h, signal, agent: false, createConnection: () => tls.connect({ socket, servername: u.hostname }) });
  } else req = http.request({ ...at, method, path: u.href, headers: { host: u.host, ...h, ...auth } });
  const res = await new Promise((ok, no) => { req.on('response', ok); req.on('error', no); req.end(body); });
  const empty = [204, 304].includes(res.statusCode);
  return new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers: Object.entries(res.headers).filter(([, v]) => typeof v === 'string') });
}
