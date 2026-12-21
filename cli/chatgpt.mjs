// chatgpt — "Continue with ChatGPT": use the user's ChatGPT plan instead of an API key.
// Follows OpenAI's documented flow for open-source apps (https://developers.openai.com/siwc/token-sharing-open-source):
// the first sign-in registers a client that belongs to the user, PKCE + loopback callback, no client secret.
// Tokens live in chatgpt.json (600) next to the keys; they are never printed or logged. Shared by the CLI and the router.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pfetch } from './net.mjs';

const APP_NAME = 'codetor connect';
const REGISTER = 'dynamic_agent_client';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
// Tests point these at a server on this computer; any other override is ignored, so tokens cannot be sent elsewhere.
const local = (v) => (/^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(v || '') ? v.replace(/\/+$/, '') : '');
const ISSUER = local(process.env.CONNECT_CHATGPT_ISSUER) || 'https://auth.openai.com';
export const RESOURCE = local(process.env.CONNECT_CHATGPT_API) || 'https://api.openai.com/v1';
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;

const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function write(f, o) { // atomic: a rotated refresh token must never be half written
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); const t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, JSON.stringify(o, null, 2), { mode: 0o600 }); fs.renameSync(t, f);
}
export const signedIn = (f) => { const c = read(f); return !!(c?.refresh_token && !c.expired); };
export const account = (f) => read(f)?.email || '';

async function post(url, form) {
  const r = await pfetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'connect-plugin' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { ok: r.ok, status: r.status, j, code: typeof j.error === 'string' ? j.error : j.error?.code || '' };
}
async function verifyIdToken(token, clientId, nonce) {
  const bad = (why) => new Error(`ChatGPT sign-in returned an invalid ID token (${why}).`);
  const [h, p, s] = String(token || '').split('.'); if (!s) throw bad('format');
  const dec = (x) => JSON.parse(Buffer.from(x, 'base64url').toString('utf8'));
  const head = dec(h), body = dec(p); if (head.alg !== 'RS256') throw bad('algorithm');
  const jwks = await (await pfetch(`${ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(20000) })).json();
  const jwk = (jwks.keys || []).find((k) => k.kid === head.kid && k.kty === 'RSA'); if (!jwk) throw bad('unknown signing key');
  if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'))) throw bad('signature');
  if (body.iss !== ISSUER) throw bad('issuer');
  if (![].concat(body.aud).includes(clientId)) throw bad('audience');
  if (!(body.exp * 1000 > Date.now() - 60000)) throw bad('expired');
  if (body.nonce !== nonce) throw bad('nonce');
  if (!body.sub) throw bad('subject');
  return body;
}
const record = (old, t, extra = {}) => ({ ...old, ...extra, access_token: t.access_token, refresh_token: t.refresh_token || old.refresh_token, id_token: t.id_token || old.id_token, scopes: t.scope ? t.scope.split(' ') : old.scopes || [], expires_at: Date.now() + (t.expires_in || 3600) * 1000, saved_at: new Date().toISOString(), expired: false });

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  return new Promise((ok) => { try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }); c.once('error', () => ok(false)); c.once('spawn', () => { c.unref(); ok(true); }); } catch { ok(false); } });
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem"><h1 style="font-size:1.4rem">${esc(title)}</h1><p>${esc(text)}</p>`;

export async function login(file, { onUrl, timeoutMs = 300000, browser = openBrowser } = {}) {
  let saved = read(file) || {};
  if (!saved.host_id) { saved = { ...saved, host_id: `urn:uuid:${crypto.randomUUID()}` }; write(file, saved); } // chosen before the first sign-in and kept
  const verifier = rand(), state = rand(), nonce = rand(); let settle, answer;
  const got = new Promise((ok, no) => { settle = { ok, no }; }); got.catch(() => {});
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const reply = (code, title, text) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }); res.end(page(title, text)); };
    if (u.pathname !== '/auth/callback') return reply(404, 'Not found', '');
    if (u.searchParams.get('state') !== state) return reply(400, 'Sign-in not recognised', 'This page does not belong to the current sign-in. Start again from /connect.'); // a stray request must not end the real attempt
    if (answer) return reply(409, 'Already received', 'You can close this tab.');
    answer = reply;
    const err = u.searchParams.get('error');
    if (err) return settle.no(new Error(err === 'access_denied' ? 'The ChatGPT sign-in was cancelled.' : `ChatGPT sign-in failed: ${u.searchParams.get('error_description') || err}`));
    if (!u.searchParams.get('code')) return settle.no(new Error('ChatGPT did not return an authorization code.'));
    settle.ok({ code: u.searchParams.get('code'), clientId: u.searchParams.get('client_id') || '' });
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  const redirect = `http://127.0.0.1:${server.address().port}/auth/callback`;
  const timer = setTimeout(() => settle.no(new Error('The ChatGPT sign-in was not finished in time. Start again from /connect.')), timeoutMs);
  try {
    const url = `${ISSUER}/api/accounts/authorize?${new URLSearchParams({
      client_id: saved.client_id || REGISTER, ...(saved.client_id ? {} : { agent_name_hint: APP_NAME }), ext_agent_host_id: saved.host_id, ...(saved.email ? { login_hint: saved.email } : {}),
      response_type: 'code', redirect_uri: redirect, scope: SCOPE, resource: 'https://api.openai.com/v1', state, nonce, code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    })}`;
    onUrl?.(url);
    if (browser && !(await browser(url))) throw new Error('No browser could be opened on this computer. The ChatGPT sign-in needs one; you can use an OpenAI API key instead.');
    const cb = await got;
    if (saved.client_id && cb.clientId && cb.clientId !== saved.client_id) throw new Error('ChatGPT answered for a different account. Run: forget chatgpt all, then sign in again.');
    const clientId = saved.client_id || cb.clientId; if (!clientId) throw new Error('ChatGPT sign-in did not return a client ID. Try again.');
    const t = await post(TOKEN_URL, { grant_type: 'authorization_code', client_id: clientId, code: cb.code, code_verifier: verifier, redirect_uri: redirect, resource: 'https://api.openai.com/v1' });
    if (!t.ok || !t.j.access_token) throw new Error(`ChatGPT sign-in could not be completed (HTTP ${t.status}${t.code ? `, ${t.code}` : ''}).`);
    const id = await verifyIdToken(t.j.id_token, clientId, nonce);
    if (saved.subject && saved.client_id && saved.subject !== id.sub) throw new Error('ChatGPT answered for a different account. Run: forget chatgpt all, then sign in again.');
    if (!String(t.j.scope || '').split(' ').includes(PLAN_SCOPE) || !t.j.refresh_token) throw new Error('You signed in, but did not allow the use of your ChatGPT plan. Sign in again and allow it, or use an OpenAI API key.');
    write(file, record(saved, t.j, { client_id: clientId, subject: id.sub, email: id.email || saved.email || '' }));
    answer(200, 'You\'re using your ChatGPT plan', `Requests you send to ChatGPT models from Claude Code use your plan. Manage usage at ${USAGE_URL}. You can close this tab.`);
    return { email: id.email || '' };
  } catch (e) { answer?.(400, 'ChatGPT sign-in did not finish', e.message); throw e; }
  finally { clearTimeout(timer); await new Promise((r) => setTimeout(r, 150)); server.close(); server.closeAllConnections?.(); }
}

const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const AGAIN = 'Your ChatGPT sign-in has ended. Type /connect, choose ChatGPT and sign in again (or /connect claude to go back).';
const ended = () => Object.assign(new Error(AGAIN), { status: 400 }); // 400: Claude Code shows it at once instead of retrying
let running = null; // requests that arrive together share one refresh
export function accessToken(file, { rejected = '' } = {}) {
  const c = read(file); if (!c?.refresh_token || c.expired) return Promise.reject(ended());
  if (c.access_token && c.access_token !== rejected && c.expires_at - Date.now() > 300000) return Promise.resolve(c.access_token);
  return (running ??= refresh(file, rejected).finally(() => { running = null; }));
}
async function refresh(file, rejected) { // the refresh token rotates: only one process may use it at a time
  const lock = `${file}.lock`;
  for (let i = 0; ; i++) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 45000) fs.unlinkSync(lock); } catch { /* just released */ }
      if (i > 200) throw new Error('The ChatGPT sign-in is busy. Try again.'); await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    const c = read(file); if (!c?.refresh_token) throw ended();
    if (c.access_token !== rejected && c.expires_at - Date.now() > 300000) return c.access_token; // another process was faster
    const t = await post(TOKEN_URL, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: c.refresh_token, resource: 'https://api.openai.com/v1' });
    if (t.ok && t.j.access_token) { write(file, record(c, t.j)); return t.j.access_token; }
    if (DEAD.has(t.code)) { write(file, { ...c, expired: true, access_token: '' }); throw ended(); }
    if (c.access_token && c.access_token !== rejected && c.expires_at > Date.now()) return c.access_token; // OpenAI is briefly unreachable, the token still works
    throw new Error(`ChatGPT could not renew the sign-in (HTTP ${t.status}). Try again in a moment.`);
  } finally { try { fs.unlinkSync(lock); } catch { /* */ } }
}

export async function models(file) { // the account's own list, in OpenAI's order
  const r = await pfetch(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${await accessToken(file)}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`ChatGPT did not return its model list (HTTP ${r.status}).`);
  return ((await r.json()).models || []).filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, name: m.display_name || m.slug, free: false, ctx: m.context_window || 0, efforts: (m.supported_reasoning_levels || []).map((x) => x.effort) }));
}

// Signs out here and at OpenAI. The registration (client and host id) is kept for a later sign-in, unless `all`.
export async function logout(file, { all = false } = {}) {
  const c = read(file); if (!c) return { had: false, revoked: true }; let revoked = !c.refresh_token;
  for (let i = 0; i < 2 && !revoked; i++) try { revoked = (await post(`${ISSUER}/api/accounts/oauth/revoke`, { token: c.refresh_token, token_type_hint: 'refresh_token', client_id: c.client_id })).ok; } catch { /* offline */ }
  write(file, all ? { host_id: c.host_id } : { host_id: c.host_id, client_id: c.client_id, subject: c.subject, email: c.email });
  return { had: !!c.refresh_token, revoked };
}
