#!/usr/bin/env node
// connect — switches Claude Code's model to another provider (the engine behind the /connect command).
// Zero-dependency Node 18+. Meant for Windows, macOS and Linux (no shell/stty/ps).
// Keys never enter the chat: `/connect-key <key>` in Claude Code (a hook intercepts it before the model) or a hidden prompt in a terminal (`key`).
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readCatalogSync, refreshCatalog, deriveProviders, modelList, defaultModel, matchScore } from './catalog.mjs';
import { pfetch, hasProxy, localNoProxy } from './net.mjs';
import * as chatgpt from './chatgpt.mjs';
import { BASES, running, localModels, loadedContext } from './local.mjs';
import * as usage from './usage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CFG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SETTINGS = path.join(CFG_DIR, 'settings.json');
const DATA = process.env.CONNECT_DATA_DIR || path.join(CFG_DIR, 'connect');
const F = { keys: path.join(DATA, 'keys.json'), state: path.join(DATA, 'state.json'), bridge: path.join(DATA, 'bridge.json'), log: path.join(DATA, 'bridge.log'), pending: path.join(DATA, 'pending.json'), recent: path.join(DATA, 'model.json'), scrub: path.join(DATA, 'scrub.json'), blank: path.join(DATA, 'blank.json'), live: path.join(DATA, 'live.json'), route: path.join(DATA, 'route.json'), chatgpt: path.join(DATA, 'chatgpt.json'), usage: path.join(DATA, 'usage.json'), update: path.join(DATA, 'update.json'), opts: path.join(DATA, 'options.json'), backup: path.join(CFG_DIR, 'settings.json.connect.bak') };
const PRESETS = process.env.CONNECT_PRESETS || path.join(ROOT, 'providers.json');
const CATALOG_FILE = process.env.CONNECT_CATALOG || path.join(DATA, 'models.json');
const BRIDGE_JS = process.env.CONNECT_BRIDGE || path.join(ROOT, 'bridge', 'codetor-bridge.mjs');
const ADVISOR_OFF = { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }; // Anthropic's server-side tool makes third-party providers return HTTP 422

const die = (m) => { console.error(m); process.exit(1); };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); try { fs.chmodSync(f, 0o600); } catch { /* Windows */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- providers ----------
let _P = null; // derived list: hand-tested presets + the models.dev catalogue (OpenCode's source), cached on disk
// ChatGPT sign-in stays hidden until it has been tried with a real account and the repository has the open-source licence OpenAI's flow asks for.
const CHATGPT_ON = process.env.CONNECT_CHATGPT === '1';
const providers = () => _P ?? (_P = deriveProviders(readCatalogSync(CATALOG_FILE), readJson(PRESETS, { providers: [] }).providers.filter((p) => !p.oauth || CHATGPT_ON)));
async function ensureCatalog(force = false) { const r = await refreshCatalog(CATALOG_FILE, { force }); if (r.ok && !r.cached) _P = null; return r; }
function findPreset(q) {
  const list = providers(); if (!q) return null; const s = String(q).trim().toLowerCase();
  if (/^\d+$/.test(s)) return list[Number(s) - 1] || null;
  return list.find((x) => x.id === s || x.name.toLowerCase() === s) || list.find((x) => x.name.toLowerCase().startsWith(s) || (x.id || '').startsWith(s)) || list.find((x) => x.name.toLowerCase().includes(s)) || null;
}
const host = (u) => { try { return new URL(u).host; } catch { return u; } };

// ---------- key store ----------
const getKey = (name) => readJson(F.keys, {})[name] || '';
function putKey(name, key) {
  const d = readJson(F.keys, {}); d[name] = key; writeJson(F.keys, d);
  const live = readJson(F.live, {}); if (live[name]) { delete live[name]; writeJson(F.live, live); } // another account may offer other models
  const r = readJson(F.route, null); // a replaced key must also reach the provider in use, not only the next switch
  if (r?.kind === 'login' ? r.fallbackKey && name === 'Anthropic (your own API key)' : r?.key && r.name === name) writeJson(F.route, { ...r, [r.kind === 'login' ? 'fallbackKey' : 'key']: key });
}
// like OpenCode: a provider also counts as connected when one of its env vars (e.g. GROQ_API_KEY) is set
const envKey = (p) => { for (const n of p?.keyEnv || []) if (process.env[n]) return { key: process.env[n], from: n }; return null; };
// ChatGPT signs in instead of using a key, and a server on this computer needs neither
const keyOf = (p, name) => (p?.oauth ? (chatgpt.signedIn(F.chatgpt) ? 'signed-in' : '') : p?.local ? 'local' : getKey(name) || envKey(p)?.key || '');
// Providers whose model list is not in the catalogue: the account's own list (ChatGPT) or what is installed here (Ollama, LM Studio).
async function ownRows(p) {
  if (p?.local) return localModels(p.local); if (!p?.oauth) return null;
  const all = readJson(F.live, {}); const c = all[p.name], who = chatgpt.account(F.chatgpt);
  if (c?.rows?.length && c.who === who && Date.now() - c.ts < LIVE_TTL) return c.rows;
  try { const rows = await chatgpt.models(F.chatgpt); if (rows.length) writeJson(F.live, { ...all, [p.name]: { ts: Date.now(), who, rows } }); return rows; } catch (e) { if (c?.rows?.length && c.who === who && !e.status) return c.rows; throw e; }
}
const sameModel = (a, b) => a.provider === b.provider && a.model === b.model;
function cmdFav() { // the model in use becomes a favourite, or stops being one
  const st = readJson(F.state, {}), rt = readJson(F.route, null); if (!st.name || !rt?.model) return console.log('Pick a model with /connect first, then type /connect fav to keep it as a favourite.');
  const d = readJson(F.recent, {}); const x = { provider: st.name, model: rt.model }; const list = d.favorites || []; const had = list.some((f) => sameModel(f, x));
  writeJson(F.recent, { ...d, favorites: had ? list.filter((f) => !sameModel(f, x)) : [...list, x] });
  console.log(had ? `Removed from favourites: ${x.model}` : `★ Favourite: ${x.model} (${x.provider}). /connect next switches between your favourites.`);
}
async function cmdNext() { // one command walks through the favourites; Claude is always the last stop
  const list = (readJson(F.recent, {}).favorites || []).filter((f) => keyOf(findPreset(f.provider), f.provider)); if (!list.length) return console.log('No favourites yet. While a model is in use, type /connect fav to add it.');
  const st = readJson(F.state, {}), rt = readJson(F.route, null); const own = !st.name || rt?.kind === 'login';
  const i = own ? -1 : list.findIndex((f) => sameModel(f, { provider: st.name, model: rt?.model })); const n = list[i + 1];
  await cmdUse(n && (own || i >= 0) ? [n.provider, n.model] : own || i < 0 ? [list[0].provider, list[0].model] : ['claude']);
}
function recordRecent(name, model) { const d = readJson(F.recent, { recent: [] }); writeJson(F.recent, { ...d, recent: [{ provider: name, model }, ...(d.recent || []).filter((r) => !(r.provider === name && r.model === model))].slice(0, 10) }); }

// ---------- network ----------
const headers = (key, auth) => ({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(auth === 'api_key' ? { 'x-api-key': key } : { authorization: `Bearer ${key}`, 'x-api-key': key }) });
const scrub = (s, ...secrets) => secrets.filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s));
// Claude Code always sends tools: a model or endpoint that refuses them must fail here, not on the user's first message.
const PROBE_TOOL = { name: 'ping', description: 'Connection check', input_schema: { type: 'object', properties: {} } };
async function probe(url, key, model, auth, wait = 40000) {
  try {
    const r = await pfetch(`${url.replace(/\/+$/, '')}/v1/messages`, { method: 'POST', headers: headers(key, auth), body: JSON.stringify({ model: model.replace(/\[.*$/, ''), max_tokens: 64, tools: [PROBE_TOOL], messages: [{ role: 'user', content: 'ping' }] }), signal: AbortSignal.timeout(wait) });
    return { status: r.status, body: scrub((await r.text()).slice(0, 300), key) };
  } catch (e) { return { status: 0, body: scrub(e.message, key) }; }
}
async function listModels(url, key, auth) {
  try { const r = await pfetch(`${url.replace(/\/+$/, '')}/v1/models?limit=100`, { headers: headers(key, auth), signal: AbortSignal.timeout(20000) }); if (!r.ok) return []; return ((await r.json()).data || []).map((m) => m.id); } catch { return []; }
}
async function listModelsUp(upstream, key) {
  try { const r = await pfetch(`${upstream.replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) }); if (!r.ok) return []; const j = await r.json(); return (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean); } catch { return []; }
}
const isFree = (m) => /(-|:)free$/i.test(m);

// ---------- settings.json ----------
// A running Claude Code window applies `env` changes live but never un-sets a variable that was REMOVED from the file:
// it would keep calling the old (possibly stopped) address. So a value is cleared by writing '' and the empty entries
// are deleted a few seconds later, when every window has seen them (settle), or at the next launch.
// Only values this plugin wrote are ever cleared: a '' would also hide a key the user keeps in the shell.
const val = (v) => (v === undefined || v === null || v === '' ? null : v);
function blankKey(env, k) { env[k] = ''; const b = readJson(F.blank, []); if (!b.includes(k)) writeJson(F.blank, [...b, k]); }
const release = (env, k) => { if (val(env[k]) !== null) blankKey(env, k); };
const SETTLE_MS = Number(process.env.CONNECT_SETTLE_MS ?? 8000);
function settleSoon() { if (SETTLE_MS && readJson(F.blank, null)) try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'clean-blanks'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* the next launch cleans up */ } }
function cleanBlanks() {
  const b = readJson(F.blank, null); if (!b) return;
  const cfg = readJson(SETTINGS, {}); let n = 0;
  for (const k of b) if (cfg.env && cfg.env[k] === '') { delete cfg.env[k]; n++; }
  if (n) { if (!Object.keys(cfg.env).length) delete cfg.env; writeJson(SETTINGS, cfg); }
  try { fs.unlinkSync(F.blank); } catch { /* not present */ }
}
// A key this plugin stored must never sit in settings.json: old versions wrote it there, and a restored old settings file brings it back.
// Claude Code would then ignore /login and bill that key. Such a key is removed together with the values written beside it, and never "restored".
const ownKeys = () => new Set(Object.values(readJson(F.keys, {})).filter((k) => k && k.length >= 12));
const isRouterUrl = (u) => /^http:\/\/127\.0\.0\.1:\d+(\/r\/[0-9a-f]+)?\/?$/.test(String(u || ''));
function dropLeftovers(env) {
  const mine = ownKeys(); let hit = false;
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) if (val(env[k]) && mine.has(env[k])) { blankKey(env, k); hit = true; }
  if (!readJson(F.state, null) && isRouterUrl(env.ANTHROPIC_BASE_URL)) { blankKey(env, 'ANTHROPIC_BASE_URL'); if (val(env.ANTHROPIC_AUTH_TOKEN)) blankKey(env, 'ANTHROPIC_AUTH_TOKEN'); hit = true; }
  if (hit) for (const k of Object.keys(env)) if (/^ANTHROPIC_(BASE_URL|MODEL|SMALL_FAST_MODEL|DEFAULT_\w+_MODEL)$|^CLAUDE_CODE_(DISABLE_ADVISOR_TOOL|SUBAGENT_MODEL|EFFORT_LEVEL|AUTO_COMPACT_WINDOW)$/.test(k) && val(env[k]) && !(k === 'ANTHROPIC_BASE_URL' && readJson(F.state, null))) blankKey(env, k);
  return hit;
}
function healSettings() { const cfg = readJson(SETTINGS, null); if (!cfg?.env || !dropLeftovers(cfg.env)) return false; writeJson(SETTINGS, cfg); return true; }
// a key the user put into settings.json or the shell themselves: left alone, but it wins over /login, so it is pointed out
// A key the user declined in Claude Code ("Use custom API key": no) is not used by it, so it is no reason to warn. Claude Code keeps the end of such keys.
const CLAUDE_JSON = process.env.CLAUDE_CONFIG_DIR ? path.join(CFG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
const declined = (k) => (readJson(CLAUDE_JSON, {}).customApiKeyResponses?.rejected || []).some((t) => String(t).length >= 8 && k.endsWith(t));
// Without any Claude sign-in Claude Code sends nothing at all ("Not logged in"). For another provider the router replaces the credential anyway,
// so this stand-in is enough. It is never used when the user is signed in: that would look like another account and fork the conversation.
const STAND_IN = 'connect-plugin-no-claude-login';
const envNow = (n) => { const e = readJson(SETTINGS, {}).env || {}; const v = val(e[n]) || (e[n] === '' ? null : val(process.env[n])); return v === STAND_IN ? null : v; };
const hasClaudeLogin = () => !!(readJson(CLAUDE_JSON, {}).oauthAccount || envNow('CLAUDE_CODE_OAUTH_TOKEN'));
const strayKey = () => {
  const get = envNow;
  const key = get('ANTHROPIC_API_KEY'); return !!get('ANTHROPIC_AUTH_TOKEN') || !!(key && !declined(key));
};
const STRAY_NOTE = 'Note: Claude Code is using an Anthropic API key that you set yourself, not your /login. To use /login instead, remove ANTHROPIC_API_KEY from your settings or shell and restart Claude Code.';

function applySettings({ name, url, token, extra }) {
  const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {}; dropLeftovers(cfg.env);
  const st = readJson(F.state, {}); const prev = st.previous || {}; const mine = ownKeys();
  for (const k of Object.keys(prev)) if (mine.has(prev[k])) prev[k] = null;
  const want = { ANTHROPIC_BASE_URL: url, ...(token ? { ANTHROPIC_AUTH_TOKEN: token } : {}), ...(extra || {}) };
  // restore keys the previous provider wrote and the new one does not need (leave no leftovers)
  for (const k of st.managed || []) if (!(k in want)) { if (prev[k] == null) release(cfg.env, k); else cfg.env[k] = prev[k]; delete prev[k]; }
  for (const [k, v] of Object.entries(want)) { if (!(k in prev)) prev[k] = val(cfg.env[k]) ?? (/^no_proxy$/i.test(k) ? val(process.env[k]) : null); if (val(v) === null) release(cfg.env, k); else cfg.env[k] = String(v); }
  if (fs.existsSync(SETTINGS) && !fs.existsSync(F.backup)) fs.copyFileSync(SETTINGS, F.backup);
  writeJson(F.state, { previous: prev, managed: Object.keys(want), name });
  writeJson(SETTINGS, cfg);
}
function restoreSettings() {
  const st = readJson(F.state, null); const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {}; dropLeftovers(cfg.env); const mine = ownKeys();
  // no provider recorded: still release windows that remember an old address (values the user set themselves are left alone)
  if (!st) { if (val(cfg.env.ANTHROPIC_BASE_URL) === null) blankKey(cfg.env, 'ANTHROPIC_BASE_URL'); writeJson(SETTINGS, cfg); return false; }
  for (const [k, v] of Object.entries(st.previous || {})) { if (val(v) === null || mine.has(v)) release(cfg.env, k); else cfg.env[k] = v; }
  writeJson(SETTINGS, cfg); try { fs.unlinkSync(F.state); } catch { /* not present */ }
  return true;
}

// ---------- bridge (OpenAI/Gemini translator) ----------
async function health(port) { try { return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } }
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function bridgeAlive() { const b = readJson(F.bridge, null); return !!(b && pidAlive(b.pid) && await health(b.port)); }
async function bridgeStop() {
  const b = readJson(F.bridge, null);
  if (b && pidAlive(b.pid) && await health(b.port)) { try { process.kill(b.pid); } catch { /* already gone */ } await sleep(300); }
  try { fs.unlinkSync(F.bridge); } catch { /* not present */ }
}
// Open windows need a few seconds to pick up new settings, so the old bridge is stopped a little later, by a detached helper.
function retireBridge(b) {
  if (!b || !pidAlive(b.pid)) return;
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'reap', String(b.pid), String(b.port)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
async function cmdReap(pid, port) {
  await sleep(Number(process.env.CONNECT_REAP_MS || 20000));
  const cur = readJson(F.bridge, null); if (cur && cur.pid === pid) return; // in use again
  if (pidAlive(pid) && await health(port)) { try { process.kill(pid); } catch { /* already gone */ } }
}
// One router for everything: Claude Code keeps the same local address and its own /login credential, and the route file decides where a request goes.
// A switch rewrites only that file, so nothing changes on Claude Code's side and the conversation stays the same one, with no forked copy.
const portFree = (port) => new Promise((ok) => { const t = net.createServer(); t.once('error', () => ok(false)); t.once('listening', () => t.close(() => ok(true))); t.listen(port, '127.0.0.1'); });
// Claude Code runs nothing of a plugin when it is uninstalled, so the router watches the list of installed plugins and undoes the setup itself.
const INSTALLED = path.join(CFG_DIR, 'plugins', 'installed_plugins.json');
const isInstalled = () => { try { return fs.readFileSync(INSTALLED, 'utf8').includes('"connect@codetor"'); } catch { return false; } };
const routerUrl = (b) => `http://127.0.0.1:${b.port}/r/${b.secret}`;
async function routerStart({ port, secret, fixedPort = false } = {}) {
  if (!fs.existsSync(BRIDGE_JS)) die('Bridge file not found (codetor-bridge.mjs).');
  const cur = readJson(F.bridge, null);
  if (cur?.router && pidAlive(cur.pid) && await health(cur.port)) return cur;
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  port = port || cur?.port || Number(process.env.CONNECT_ROUTER_PORT || 18741); secret = secret || (cur?.router && cur.secret) || crypto.randomBytes(16).toString('hex');
  // something else may already answer on this port: never reuse it, its secret is not ours
  if (!(await portFree(port))) {
    if (fixedPort) die(`Port ${port} is already used by another program. Run: off, then pick the provider again.`);
    let free = 0; for (let q = port + 1; q <= port + 30 && !free; q++) if (await portFree(q)) free = q;
    if (!free) die(`No free port near ${port} for the router.`); port = free;
  }
  const out = fs.openSync(F.log, 'a', 0o600);
  const child = spawn(process.execPath, [BRIDGE_JS], { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, BRIDGE_PORT: String(port), BRIDGE_ROUTE: F.route, BRIDGE_SECRET: secret, ...(isInstalled() ? { BRIDGE_WATCH: INSTALLED, BRIDGE_SETTINGS: SETTINGS, BRIDGE_CLEANUP: fileURLToPath(import.meta.url) } : {}) } });
  child.unref();
  for (let i = 0; i < 50; i++) { if (await health(port) && pidAlive(child.pid)) break; if (i === 49) { try { process.kill(child.pid); } catch { /* */ } die(`Router did not start (port ${port} may be busy). Log: ${F.log}`); } await sleep(200); }
  const b = { router: true, port, secret, pid: child.pid }; writeJson(F.bridge, b);
  return b;
}
const fallbackKey = () => (readJson(F.opts, {}).fallback ? getKey('Anthropic (your own API key)') : '');
const LOGIN_NAME = 'Claude (your own login)';

// ---------- hidden input (terminal) ----------
async function readSecret(prompt) {
  if (!process.stdin.isTTY) { const chunks = []; for await (const c of process.stdin) chunks.push(c); return Buffer.concat(chunks).toString().split(/\r?\n/)[0].trim(); }
  process.stderr.write(prompt);
  return await new Promise((resolve) => {
    let s = ''; process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const on = (ch) => {
      for (const c of ch) {
        if (c === '\u0003') { process.stderr.write('\n'); process.exit(130); }
        if (c === '\r' || c === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stderr.write('\n'); return resolve(s.trim()); }
        if (c === '\u007f' || c === '\b') s = s.slice(0, -1); else s += c;
      }
    };
    process.stdin.on('data', on);
  });
}

// ---------- entering a key without it reaching the chat (UserPromptSubmit hook) ----------
// The user types `/connect-key <key>` inside Claude Code. The hook intercepts the text BEFORE the model, stores the key and BLOCKS the prompt:
// the key is not sent to the model and does not enter the conversation history (Claude Code drops a blocked prompt from the context).
const normalizeKey = (k) => String(k || '').replace(/^["'`\s]+/, '').replace(/^bearer\s+/i, '').replace(/["'`\s]+/g, '');
const fingerprint = (k) => (k.length > 12 ? `${k.slice(0, 7)}…${k.slice(-4)}` : '***') + `, ${k.length} chars`;
const PREFIX = { Anthropic: /^sk-ant-/, OpenAI: /^sk-/, DeepSeek: /^sk-/, Gemini: /^(AIza|AQ\.)/ };
function keyWarning(name, key) {
  const base = Object.keys(PREFIX).find((n) => name.startsWith(n)); const re = base && PREFIX[base];
  if (re && !re.test(key)) return ` Warning: ${base} keys do not usually start like this. Is it the right key?`;
  if (key.length < 20) return ' Warning: the key is very short; it may have been pasted incompletely.';
  return '';
}
const PENDING_TTL = 15 * 60 * 1000;
function cmdPending(q, model) {
  const p = findPreset(q); const name = p ? p.name : q; if (!name) die('Usage: pending <provider> [model]');
  writeJson(F.pending, { name, model: model || '', ts: Date.now() }); console.log(`PENDING: ${name}. The user should now type: /connect-key <key>`);
}

// Claude Code also records typed prompts in local logs (projects/**/*.jsonl, history.jsonl). If a stored key is found there,
// it is overwritten in place with the same number of "x" characters (no truncation, so Claude Code's own appends are not disturbed).
function walkFiles(dir, out = []) { let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; } for (const e of ents) { const f = path.join(dir, e.name); if (e.isDirectory()) walkFiles(f, out); else if (/\.jsonl$/.test(e.name)) out.push(f); } return out; }
const SCRUB_TTL = 24 * 3600 * 1000;
function addScrub(k) { const now = Date.now(); const list = readJson(F.scrub, []).filter((e) => now - e.ts < SCRUB_TTL && e.k !== k); list.push({ k, ts: now }); writeJson(F.scrub, list); }
function scrubFiles() {
  const pend = readJson(F.scrub, []).filter((e) => Date.now() - e.ts < SCRUB_TTL).map((e) => e.k);
  const keys = [...new Set([...Object.values(readJson(F.keys, {})), ...pend])].filter((k) => k && k.length >= 12); if (!keys.length) return 0;
  const files = [...walkFiles(path.join(CFG_DIR, 'projects')), path.join(CFG_DIR, 'history.jsonl')].filter((f) => fs.existsSync(f));
  let fixed = 0;
  for (const f of files) {
    let buf; try { buf = fs.readFileSync(f); } catch { continue; }
    const hits = []; for (const k of keys) { const kb = Buffer.from(k); let i = buf.indexOf(kb); while (i >= 0) { hits.push([i, kb.length]); i = buf.indexOf(kb, i + kb.length); } }
    if (!hits.length) continue;
    let fd; try { fd = fs.openSync(f, 'r+'); for (const [pos, len] of hits) fs.writeSync(fd, Buffer.alloc(len, 'x'), 0, len, pos); fixed += hits.length; } catch { /* locked: next time */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return fixed;
}
// Tool ids written before 0.6.5 carried Gemini's raw base64 signature (+ / =), and Anthropic rejects a whole conversation for one such id.
// They are neutralised in place, byte for byte the same length, so a transcript that is still being appended to stays intact.
// '__tsig__x0_...' tells the bridge "no usable signature here".
function repairFiles() {
  const MARK = Buffer.from('__tsig__'); let fixed = 0;
  const idChar = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
  const b64Char = (c) => c === 43 || c === 47 || c === 61;
  for (const f of walkFiles(path.join(CFG_DIR, 'projects'))) {
    let buf; try { buf = fs.readFileSync(f); } catch { continue; }
    const hits = []; let i = buf.indexOf(MARK);
    while (i >= 0) {
      const s = i + MARK.length; let e = s; let bad = false;
      while (e < buf.length && (idChar(buf[e]) || b64Char(buf[e]))) { if (b64Char(buf[e])) bad = true; e++; }
      if (bad && e - s >= 3) hits.push([s, e]);
      i = buf.indexOf(MARK, e);
    }
    if (!hits.length) continue;
    let fd; try {
      fd = fs.openSync(f, 'r+');
      for (const [s, e] of hits) { const part = Buffer.from(buf.subarray(s, e)); for (let k = 0; k < part.length; k++) if (b64Char(part[k])) part[k] = 95; part.write('x0_', 0, 'latin1'); fs.writeSync(fd, part, 0, part.length, s); }
      fixed += hits.length;
    } catch { /* locked: next time */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return fixed;
}
const REPAIR_NOTE = 'If an open conversation still answers "tool_use.id: String should match pattern", close it and reopen it with: claude --resume';
function cmdRepair() { const n = repairFiles(); console.log(n ? `Repaired ${n} old tool id(s). ${REPAIR_NOTE}` : 'Nothing to repair.'); }
async function cmdScrub(delaySec) { if (delaySec) { await sleep(Number(delaySec) * 1000); scrubFiles(); await sleep(20000); } const n = scrubFiles(); if (process.stdout.isTTY || delaySec === undefined) console.log(`Scrubbed: ${n} place(s)`); }
function scrubSoon() { try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'scrub', '4'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* silent */ } }
async function cmdHookKey() { // stdin: Claude Code hook JSON ({prompt: "..."}). Unrelated prompts are left alone.
  let raw = ''; for await (const c of process.stdin) raw += c;
  // self-healing: a bridge that died is started again before this message goes out
  if (readJson(F.bridge, null) && !(await bridgeAlive())) spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'ensure'], { stdio: 'ignore', timeout: 15000, windowsHide: true });
  let prompt = ''; try { prompt = String(JSON.parse(raw).prompt || ''); } catch { return; }
  // going back must work even when the current provider cannot answer (no credit, limit, offline): handled here, before any model
  const quick = prompt.trim().match(/^\/(?:connect:)?connect\s+(claude|off|status|usage|fav|next)$/i);
  if (quick) {
    const a = quick[1].toLowerCase(); const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...(a === 'claude' ? ['use', 'claude'] : [a])], { encoding: 'utf8', timeout: 60000 });
    console.log(JSON.stringify({ decision: 'block', reason: `${r.stdout || ''}${r.stderr || ''}`.trim() || 'Done.' })); return;
  }
  let m = prompt.trim().match(/^\/(?:connect:)?connect-key(?:\s+([\s\S]*))?$/);
  // like OpenCode's key prompt: right after /connect asked for a key, the next message that is nothing but a key-like token IS the key
  if (!m) {
    const pend = readJson(F.pending, null); const tok = prompt.trim();
    if (pend && Date.now() - pend.ts < PENDING_TTL && /^(bearer\s+)?["'`]?[A-Za-z0-9._~+\-\/=]{20,}["'`]?$/i.test(tok) && !/^\//.test(tok)) m = [tok, tok]; else return;
  }
  const args = (m[1] || '').trim().split(/\s+/).filter(Boolean);
  const block = (reason) => { console.log(JSON.stringify({ decision: 'block', reason })); };
  const early = (reason) => { const raw = args.join(''); if (raw.length >= 12) { addScrub(normalizeKey(args.join(' '))); scrubSoon(); } block(reason); };
  let name = '', keyRaw = '';
  const named = args.length >= 2 && findPreset(args[0]);
  if (named) { name = named.name; keyRaw = args.slice(1).join(' '); }
  else { const pend = readJson(F.pending, null); if (pend && Date.now() - pend.ts < PENDING_TTL) name = pend.name; keyRaw = args.join(' '); }
  if (!keyRaw) return block('No key given. Type: /connect-key <key> (or /connect-key gemini <key>).');
  if (!name) return early('It is not known which provider this key is for. Type: /connect-key gemini <key>, or pick a provider with /connect first.');
  const key = normalizeKey(keyRaw); putKey(name, key); scrubSoon();
  const pend0 = readJson(F.pending, null); const wasPending = !named && pend0 && pend0.name === name;
  try { fs.unlinkSync(F.pending); } catch { /* not present */ }
  if (wasPending) { // came from a /connect choice: switch as soon as the key is stored
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'use', name, ...(pend0.model ? [pend0.model] : [])], { encoding: 'utf8', env: process.env, timeout: 60000 });
    const out = String((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(Boolean).slice(0, 3).join(' ');
    const needModel = /model name is required/.test(out);
    return block(`${name}: key saved (${fingerprint(key)}). ${needModel ? 'Now pick a model: type /connect ' + name.split(/[\s(]/)[0].toLowerCase() + '.' : out}${out.startsWith('OK') || needModel ? '' : ' If the key is wrong, type it again: /connect-key <key>.'}${keyWarning(name, key)} The key was not sent to the model.`);
  }
  block(`Key for ${name} saved (${fingerprint(key)}). The key was not sent to the model.${keyWarning(name, key)} To continue: /connect ${name.split(/[\s(]/)[0].toLowerCase()}`);
}


// ---------- commands ----------
const rowText = (x, i, keys) => `${i + 1}) ${x.name}  ${x.base_url ? host(x.base_url) : x.bridge ? 'bridge → ' + host(x.bridge.upstream) : 'api.anthropic.com'}  [${x.tier || '?'} · ${x.status || 'untested'}]${keys[x.name] ? '  ✓ key saved' : envKey(x) ? `  ✓ key in $${envKey(x).from}` : ''}`;
async function cmdList(filter) {
  await ensureCatalog();
  const keys = readJson(F.keys, {}); const all = providers();
  if (filter === 'free') { console.log('Providers with free models or a free tier (free = priced at zero in the catalogue, or a free plan):'); all.forEach((x, i) => { if (x.freeCount || /free/i.test(x.tier || '')) console.log(rowText(x, i, keys)); }); return; }
  console.log('0) Claude (your own account / subscription)  NO KEY NEEDED: the Claude you signed in to with /login  [subscription]  → /connect claude');
  const pop = all.filter((x) => x._rank < 100); const rest = all.length - pop.length;
  console.log('Popular:'); pop.forEach((x) => console.log(rowText(x, all.indexOf(x), keys)));
  if (filter === 'all') { console.log('Other:'); all.forEach((x, i) => { if (x._rank >= 100) console.log(rowText(x, i, keys)); }); }
  else if (rest > 0) console.log(`Other: ${rest} more providers from the models.dev catalogue. Search: search <name>  |  everything: list all`);
}
async function cmdSearch(q) {
  if (!q) die('Usage: search <text>'); await ensureCatalog(); const keys = readJson(F.keys, {}); const all = providers();
  const hits = all.map((x, i) => ({ x, i, s: Math.max(matchScore(x.name, q), matchScore(x.id || '', q)) })).filter((h) => h.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 15);
  if (!hits.length) return console.log(`No provider matches "${q}". Custom endpoint: use <name> <model> --openai <URL>`);
  hits.forEach((h) => console.log(rowText(h.x, h.i, keys)));
}
function cmdRecent() { const d = readJson(F.recent, { recent: [] }); if (!d.recent?.length) return console.log('No recent models yet.'); d.recent.slice(0, 5).forEach((r) => console.log(`${r.provider} | ${r.model}`)); }
async function cmdRefresh(arg) { await checkUpdate(arg === 'force'); const r = await ensureCatalog(arg === 'force'); console.log(r.ok ? (r.cached ? 'Catalogue is fresh (under an hour old).' : 'Catalogue updated.') : `Catalogue not updated (${r.reason}).`); }
async function cmdLogin(q) {
  if (findPreset(q || 'chatgpt')?.oauth !== 'chatgpt') die('Only ChatGPT has a sign-in. Other providers use a key: /connect-key <key>');
  const tty = process.stdout.isTTY; if (tty) console.log('Opening your browser to sign in with ChatGPT…');
  try { const r = await chatgpt.login(F.chatgpt, { onUrl: (u) => { if (tty) console.log(`If it does not open, visit:\n${u}`); }, ...(process.env.CONNECT_NO_BROWSER || (tty && process.env.SSH_CONNECTION) ? { browser: null } : {}) }); console.log(`OK: signed in with ChatGPT${r.email ? ` (${r.email})` : ''}.`); } catch (e) { die(e.message); }
}
const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
function limitText() {
  const l = usage.load(F.usage).limits; if (!l) return ''; const now = Date.now() / 1000;
  const one = (x, label) => (x && (!x.reset || x.reset > now) ? `${label} ${Math.round(x.used * 100)}% used${x.reset ? `, resets ${new Date(x.reset * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}` : '');
  return [one(l.h5, '5 hours:'), one(l.d7, 'week:')].filter(Boolean).join('  ·  ');
}
function cmdUsage() {
  const days = usage.load(F.usage).days || {}; const keys = Object.keys(days).sort(); const sum = {};
  for (const d of keys) for (const [k, r] of Object.entries(days[d])) { const x = (sum[k] ??= { n: 0, t: 0, out: 0, cost: 0, priced: true, today: 0 }); x.n += r.n; x.t += r.in + r.cr + r.cw; x.out += r.out; x.cost += r.cost; x.priced &&= r.priced; if (d === usage.today()) x.today += r.cost; }
  const rows = Object.entries(sum).sort((a, b) => b[1].cost - a[1].cost || b[1].t - a[1].t);
  if (!rows.length) console.log('No usage recorded yet. Requests to other providers are counted from now on.');
  else {
    console.log(`Usage since ${keys[0]} (estimated from list prices):`);
    for (const [k, x] of rows) { const [name, model] = k.split('\t'); const p = findPreset(name); console.log(`  ${model} · ${name}: ${x.n} requests, ${tok(x.t)} in, ${tok(x.out)} out, ${p?.oauth ? 'in your ChatGPT plan' : p?.local ? 'free' : x.priced ? `${usage.money(x.cost)} (today ${usage.money(x.today)})` : 'price unknown'}`); }
    console.log(`  Total: ${usage.money(rows.reduce((a, [, x]) => a + x.cost, 0))}, today ${usage.money(usage.spentToday(F.usage))}${rows.some(([k, x]) => !x.priced && !findPreset(k.split('\t')[0])?.oauth && !findPreset(k.split('\t')[0])?.local) ? ', without the models whose price is unknown' : ''}. The provider's own bill is what counts.`);
  }
  const l = limitText(); if (l) console.log(`Claude plan: ${l}`);
  if (chatgpt.signedIn(F.chatgpt)) console.log(`ChatGPT plan: ${chatgpt.USAGE_URL}`);
}
async function cmdForget(q, more) {
  const keys = readJson(F.keys, {});
  if (!q) die('Usage: forget <provider> | forget all');
  if (q === 'all') { const n = Object.keys(keys).length; writeJson(F.keys, {}); await chatgpt.logout(F.chatgpt, { all: true }); await cmdOff(); console.log(`Deleted ${n} key(s). Claude Code is back on your own account.`); return; }
  const p = findPreset(q); const name = p ? p.name : q;
  if (p?.oauth) {
    const was = readJson(F.route, null)?.oauth; if (was) await cmdOff(); const r = await chatgpt.logout(F.chatgpt, { all: more === 'all' });
    return console.log(r.had ? `Signed out of ChatGPT.${r.revoked ? '' : ' OpenAI could not be reached to confirm it: you can also remove "codetor connect" in ChatGPT Settings.'}` : 'You are not signed in to ChatGPT.');
  }
  if (!(name in keys)) { console.log(`No stored key for ${name}.`); return; }
  const active = readJson(F.state, {}).name === name; delete keys[name]; writeJson(F.keys, keys);
  if (active) await cmdOff();
  console.log(`Deleted the ${name} key.${active ? ' It was the active provider, so Claude Code is back on your own account.' : ''} To add a new one, pick it with /connect and type /connect-key <key>.`);
}
async function cmdKeys() {
  const keys = readJson(F.keys, {}); const seen = new Set(); let n = 0;
  providers().forEach((x, i) => { const e = envKey(x); if (keys[x.name]) { console.log(`${i + 1}) ${x.name}: key SAVED (${fingerprint(keys[x.name])})`); n++; } else if (e) { console.log(`${i + 1}) ${x.name}: key from environment variable $${e.from}`); n++; } seen.add(x.name); });
  for (const k of Object.keys(keys)) if (!seen.has(k)) { console.log(`-) ${k}: key SAVED (${fingerprint(keys[k])})`); n++; }
  if (!n) console.log('No keys saved yet.');
}

// Model ids a bridged provider serves to the stored key right now (cached for six hours); null when unknown.
const LIVE_TTL = 6 * 3600 * 1000;
async function liveIds(p) {
  const up = p?.bridge?.upstream; const key = up && keyOf(p, p.name); if (!key || process.env.CONNECT_NO_FETCH) return null;
  const all = readJson(F.live, {}); const c = all[p.name]; if (c && Date.now() - c.ts < LIVE_TTL) return new Set(c.ids);
  try { const ids = await listModelsUp(up, key); if (!ids.length) return c ? new Set(c.ids) : null; all[p.name] = { ts: Date.now(), ids }; writeJson(F.live, all); return new Set(ids); } catch { return c ? new Set(c.ids) : null; }
}

async function cmdModels(q, ...more) {
  await ensureCatalog();
  const p = findPreset(q); if (!p) die('No such provider.');
  const showAll = more.includes('--all'); const query = more.filter((a) => !a.startsWith('--')).join(' ');
  if (p.oauth || p.local) { if (!keyOf(p, p.name)) die('NOT_SIGNED_IN: run login chatgpt first'); let rows; try { rows = await ownRows(p); } catch (e) { die(e.message); } return rows.forEach((r) => console.log(`${r.id}  ${r.name}${r.ctx ? `  ${Math.round(r.ctx / 1000)}k ctx` : ''}`)); }
  const ml = modelList(p, { all: showAll, live: await liveIds(p) });
  const def = p.model || (ml ? defaultModel(ml.rows) : '');
  if (def) console.log(`RECOMMENDED: ${def}`);
  if (ml && ml.rows.length) { // catalogue data: no key needed, free models first (like OpenCode's picker)
    let rows = ml.rows; if (query) rows = rows.filter((r) => Math.max(matchScore(r.id, query), matchScore(r.name, query)) > 0);
    rows.slice(0, 40).forEach((r) => console.log(`${r.id}  ${r.name}${r.free ? '  [FREE]' : ''}${r.ctx ? `  ${Math.round(r.ctx / 1000)}k ctx` : ''}`));
    if (rows.length > 40) console.log(`... and ${rows.length - 40} more (narrow it: models ${q} <text>)`);
    if (ml.hidden) console.log(`(${ml.hidden} model(s) without tool calling are hidden because Claude Code needs tools; add --all to show them)`);
    return;
  }
  const key = keyOf(p, p.name); if (!key) die(`NO_KEY: ${p.name} needs a key (pending + /connect-key).`);
  const ids = p.bridge ? await listModelsUp(p.bridge.upstream, key) : await listModels(p.base_url || 'https://api.anthropic.com', key, p.auth || 'bearer');
  if (!ids.length) return console.log('(the service gives no model list; type the model name yourself)');
  const rest = ids.filter((m) => !isFree(m));
  ids.filter(isFree).forEach((m) => console.log(`${m}  [FREE]`)); rest.slice(0, 40).forEach((m) => console.log(m));
  if (rest.length > 40) console.log(`... and ${rest.length - 40} more model(s)`);
}

const isOwnClaude = (q) => /^(claude|subscription|account|login|default|standard)\b/i.test(String(q || '').trim());
async function cmdUse(args) {
  const q = args[0]; if (!q) die('Usage: use <provider> [model] [--url URL | --openai URL]');
  let model = '', urlArg = '', openai = '';
  for (let i = 1; i < args.length; i++) { if (args[i] === '--url') urlArg = args[++i] || ''; else if (args[i] === '--openai') openai = args[++i] || ''; else model = args[i]; }
  let route, name, extra = {}, probeModel = '', isLocal = '';
  if (isOwnClaude(q)) { // the user's own Claude account (/login): no key, requests pass through untouched
    name = LOGIN_NAME; route = { kind: 'login', name, fallbackKey: fallbackKey() };
  } else {
    const p = findPreset(q); name = p ? p.name : q;
    const url = urlArg || (p?.base_url ?? ''); const auth = p?.auth || 'bearer'; let own = null; if (p && keyOf(p, name)) try { own = await ownRows(p); } catch (e) { die(e.message); }
    if (own && !own.length) die(p.local ? `No model that can use tools is installed in ${p.name}. Install one first, for example: ollama pull qwen3` : `${name} offers no models for this account.`);
    model = model || p?.model || (own ? own[0].id : p && modelList(p) ? defaultModel(modelList(p).rows) : '');
    const upstream = openai || (p?.local ? `${BASES[p.local]()}/v1` : p?.oauth ? chatgpt.RESOURCE : p?.bridge?.upstream) || '';
    const info = own?.find((r) => r.id === model); const cat = p?.models?.[model.replace(/\[1m\]$/, '')];
    isLocal = p?.local || '';
    if (!url && auth !== 'api_key' && !upstream) die('A URL is required: --url https://... (Anthropic format) or --openai https://... (OpenAI format)');
    const key = keyOf(p, name); if (!key && p?.oauth) die('NOT_SIGNED_IN: the user is not signed in to ChatGPT. Run: login chatgpt (it opens the browser)');
    if (!key) die(`NO_KEY: no key for ${name}. The user must enter it: run pending "${name}", then the user types /connect-key <key>`);
    if (upstream && !model) die(`A model name is required: use "${name}" <model>`);
    if (url && !upstream && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost))/.test(url)) die('The URL must start with https://.');
    const about = { efforts: info?.efforts || cat?.reasoning_options?.find((o) => o.type === 'effort')?.values || [], price: p?.local || p?.oauth ? null : cat?.cost || null };
    route = upstream ? { kind: 'openai', name, upstream, key: p?.oauth ? '' : key, ...(p?.oauth ? { oauth: p.oauth } : {}), model, ...about } : { kind: 'anthropic', name, upstream: url || 'https://api.anthropic.com', key, auth, model, small: p?.small_model || '', price: about.price };
    // Anthropic itself with an API key: the Claude model stays the one chosen with /model (the catalogue model is used for the check only)
    if (route.upstream === 'https://api.anthropic.com') { probeModel = model; route.model = ''; }
    // Claude Code sizes its context for a Claude model: a provider with a smaller window gets its own compaction limit
    const ctx = info?.ctx || p?.models?.[model]?.limit?.context; const win = p?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW || (ctx ? String(Math.floor(ctx * 0.75)) : '');
    if (win && route.upstream !== 'https://api.anthropic.com') extra.CLAUDE_CODE_AUTO_COMPACT_WINDOW = win;
  }
  // the working route stays in place until the new one has passed its check
  const legacy = readJson(F.bridge, null); const oldRoute = readJson(F.route, null);
  const b = await routerStart();
  if (route.kind !== 'login') {
    writeJson(F.route, route);
    const r = await probe(routerUrl(b), 'local', route.model || probeModel || 'claude-haiku-4-5', 'bearer', isLocal ? 240000 : 40000);
    if (r.status !== 200) { if (oldRoute) writeJson(F.route, oldRoute); else try { fs.unlinkSync(F.route); } catch { /* */ } if (!readJson(F.state, null)) await bridgeStop(); die(`Check failed: HTTP ${r.status} ${scrub(r.body, route.key)}\nNothing was changed.`); }
  } else writeJson(F.route, route);
  // behind a proxy Claude Code would send even 127.0.0.1 through it: exempt this computer
  if (hasProxy()) { extra.NO_PROXY = localNoProxy(); extra.no_proxy = extra.NO_PROXY; }
  const signedIn = hasClaudeLogin() || strayKey();
  applySettings({ name, url: routerUrl(b), token: route.kind !== 'login' && !signedIn ? STAND_IN : null, extra }); settleSoon();
  if (legacy && !legacy.router) retireBridge(legacy);
  if (route.model) recordRecent(name, route.model);
  if (route.kind === 'login') { console.log(`OK: ${name}. The conversation continues in the same window.${route.fallbackKey ? ' When the plan limit is reached, the stored Anthropic API key takes over.' : ''}`); if (model) console.log(`Note: to pick a Claude model, type /model in Claude Code (requested: ${model}).`); }
  else console.log(`OK: ${name}${route.model ? ` (model: ${route.model})` : ''} — check passed. The conversation continues in the same window.`);
  if (probeModel !== '' || route.upstream === 'https://api.anthropic.com') console.log('The Claude model is the one picked with /model; usage is billed to your API key.');
  if (route.oauth) { const o = readJson(F.opts, {}); if (!o.toldPlan) { writeJson(F.opts, { ...o, toldPlan: true }); console.log(`You're using your ChatGPT plan. Manage usage: ${chatgpt.USAGE_URL}`); } }
  if (isLocal) { const got = await loadedContext(isLocal, route.model); if (got && got < 32000) console.log(`WARNING: Ollama loaded this model with room for only ${got} tokens; Claude Code needs at least 32000. Set OLLAMA_CONTEXT_LENGTH=64000 for Ollama and restart it, or answers will be wrong.`); }
  if (route.kind === 'login' && !signedIn) console.log('Note: no Claude sign-in was found on this computer. Type /login to sign in.');
  if (route.kind === 'login' && strayKey()) console.log(STRAY_NOTE);
  console.log('Full reset to plain Claude Code: off');
}

async function cmdOff() {
  const old = readJson(F.bridge, null); const had = restoreSettings();
  try { fs.unlinkSync(F.bridge); } catch { /* not present */ }
  try { fs.unlinkSync(F.route); } catch { /* not present */ }
  retireBridge(old); settleSoon();
  let fixed = 0; try { fixed = repairFiles(); } catch { /* silent */ }
  console.log(had ? 'Restored: Claude Code works with Anthropic again.' : 'Already in default mode.');
  if (fixed) console.log(`Repaired ${fixed} old tool id(s) left by an earlier version. ${REPAIR_NOTE}`);
  if (strayKey()) console.log(STRAY_NOTE);
}

// When the own-login plan limit is reached (HTTP 429), the same request is sent once more with the stored Anthropic API key. Off unless switched on.
function cmdFallback(arg) {
  const o = readJson(F.opts, {});
  if (arg === 'on' || arg === 'off') {
    if (arg === 'on' && !getKey('Anthropic (your own API key)')) die('NO_KEY: store an Anthropic API key first (pick "Anthropic (your own API key)" in /connect).');
    o.fallback = arg === 'on'; writeJson(F.opts, o);
    const r = readJson(F.route, null); if (r?.kind === 'login') writeJson(F.route, { ...r, fallbackKey: fallbackKey() });
  }
  console.log(`Fallback to the Anthropic API key when the plan limit is reached: ${o.fallback ? 'ON (API usage is billed to your key)' : 'off'}`);
}

async function cmdStatus() {
  const st = readJson(F.state, null); const r = readJson(F.route, null);
  if (strayKey()) console.log(STRAY_NOTE);
  if (!st) return console.log('Active: plain Claude Code (your own login). No provider configured.');
  console.log(`Active: ${st.name}`);
  if (r?.kind === 'login' && limitText()) console.log(`  plan   : ${limitText()}`);
  if (r?.kind === 'login') console.log(`  goes to: Anthropic with your own login${r.fallbackKey ? ' (API key takes over at the plan limit)' : ''}`);
  else if (r) { console.log(`  goes to: ${host(r.upstream)}`); console.log(`  model  : ${r.model || '(the Claude model picked with /model)'}`); if (r.efforts?.length) console.log(`  effort : follows /effort (${r.efforts.join(', ')})`); const c = r.price ? usage.spentToday(F.usage, r.name) : 0; if (r.price) console.log(`  today  : about ${usage.money(c)}`); }
  const b = readJson(F.bridge, null); if (b) console.log(`  router : ${await bridgeAlive() ? `running (port ${b.port})` : 'STOPPED → ensure'}`);
}

async function cmdEnsure(quiet = false) {
  const b = readJson(F.bridge, null); if (!b || !readJson(F.state, null)) return; // nothing routed: silent
  if (!b.router) return; // state left by a version before the router: the next /connect choice replaces it
  if (await bridgeAlive()) return;
  try { fs.unlinkSync(F.bridge); } catch { /* */ }
  await routerStart({ port: b.port, secret: b.secret, fixedPort: true });
  if (!quiet) console.log(`Router restored (port ${b.port}).`);
}

// A plugin command is registered as /connect:connect. For a bare /connect we write an ordinary user-level command file.
// Only our marked file is updated: the user's own connect.md is never touched.
const MARK = '<!-- connect-plugin:managed -->';
function cmdSetupCommand(quiet) { for (const n of ['connect', 'connect-key']) setupOne(n, quiet); }
function setupOne(name, quiet) {
  const src = path.join(ROOT, 'commands', `${name}.md`); if (!fs.existsSync(src)) return;
  const abs = path.join(ROOT, 'cli', 'connect.mjs').replace(/\\/g, '/');
  let body = fs.readFileSync(src, 'utf8').split('${CLAUDE_PLUGIN_ROOT}/cli/connect.mjs').join(abs);
  body = body.replace(/^---\n([\s\S]*?)\n---\n/, (m, fm) => `---\n${fm}\n---\n${MARK}\n`);
  const dest = path.join(CFG_DIR, 'commands', `${name}.md`);
  const cur = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
  if (cur !== null && !cur.includes(MARK)) { if (!quiet) console.log(`${name}.md already exists (not ours), left untouched.`); return; }
  if (cur === body) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, body);
  if (!quiet) console.log(`Written: ${dest} (bare /connect)`);
}
// ---------- update notice ----------
// The newest version is read from the plugin's own repository a few times a day, in the background. Nothing is installed by itself:
// the user is told, and updates with /connect update.
const UPDATE_URL = process.env.CONNECT_UPDATE_URL || 'https://raw.githubusercontent.com/codetor-sh/codetor-provider/main/.claude-plugin/plugin.json';
const UPDATE_CMD = 'claude plugin marketplace update codetor && claude plugin update connect@codetor';
const localVersion = () => readJson(path.join(ROOT, '.claude-plugin', 'plugin.json'), {}).version || '';
const isNewer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const updateCheckDue = (u = readJson(F.update, {})) => Date.now() - Math.max(u.ts || 0, u.tried || 0) > 270e3; // a little under the dialog's 5-minute timer
async function checkUpdate(force = false) {
  if (process.env.CONNECT_NO_FETCH && !process.env.CONNECT_UPDATE_URL) return;
  const u = readJson(F.update, {}); if (!force && !updateCheckDue(u)) return;
  writeJson(F.update, { ...u, tried: Date.now() }); // several windows, or no internet: still one attempt per 5 minutes on this computer
  try { const r = await pfetch(UPDATE_URL, { headers: { 'user-agent': 'connect-plugin' }, signal: AbortSignal.timeout(8000) }); if (!r.ok) return; const v = String((await r.json()).version || ''); if (/^\d+\.\d+\.\d+$/.test(v)) writeJson(F.update, { ...readJson(F.update, {}), ts: Date.now(), latest: v }); } catch { /* offline: next time */ }
}
const updateAvailable = () => { const l = readJson(F.update, {}).latest; const v = localVersion(); return l && v && isNewer(l, v) ? l : ''; };
function updateNoteOnce() { const l = updateAvailable(); if (!l) return ''; const u = readJson(F.update, {}); if (u.told === l) return ''; writeJson(F.update, { ...u, told: l }); return `connect ${l} is available (you have ${localVersion()}). Update: type /connect update, or run in a terminal: ${UPDATE_CMD}  Then restart Claude Code.`; }
async function cmdUpdateCheck() { await checkUpdate(true); const l = updateAvailable(); console.log(l ? `UPDATE ${l} (installed: ${localVersion()}). Run: ${UPDATE_CMD}` : `Up to date (${localVersion()}).`); }

const WELCOME = 'connect is installed. Type /connect to pick a model provider (GPT, Gemini, DeepSeek, your own Anthropic key and more). The conversation stays the same when you switch. Back to your own Claude at any time: /connect claude. Undo everything: /connect off.';
// A setup written by a version before the router pointed Claude Code straight at a provider: move it onto the router, or back to plain Claude Code.
function migrateLegacy() {
  const st = readJson(F.state, null); const b = readJson(F.bridge, null); if (!st || b?.router) return;
  const self = fileURLToPath(import.meta.url); const model = b?.model || readJson(SETTINGS, {}).env?.ANTHROPIC_MODEL || '';
  const r = spawnSync(process.execPath, [self, 'use', st.name, ...(model ? [model] : [])], { stdio: 'ignore', timeout: 60000 });
  if (r.status !== 0) spawnSync(process.execPath, [self, 'off'], { stdio: 'ignore', timeout: 30000 });
}
function welcomeOnce() { const o = readJson(F.opts, {}); if (o.welcomed) return ''; writeJson(F.opts, { ...o, welcomed: true }); return WELCOME; }
const HEALED = 'connect removed an old API key from settings.json that was overriding your /login. If requests still use it, restart Claude Code once.';
function startupNotes(healed) { const notes = [healed && HEALED, welcomeOnce(), updateNoteOnce()].filter(Boolean); if (notes.length) console.log(JSON.stringify({ systemMessage: notes.join('  ') })); }
// Everything the plugin wrote outside its own folder: settings, router, and the bare /connect command files (which would need a model once the plugin is gone).
async function cmdCleanup() {
  await cmdOff();
  for (const n of ['connect', 'connect-key']) { const f = path.join(CFG_DIR, 'commands', `${n}.md`); try { if (fs.readFileSync(f, 'utf8').includes(MARK)) fs.unlinkSync(f); } catch { /* not present */ } }
  console.log('Clean. Now remove the plugin: claude plugin uninstall connect@codetor && claude plugin marketplace remove codetor');
}
async function cmdStartup() { try { cleanBlanks(); } catch { /* silent */ } try { repairFiles(); } catch { /* silent */ } try { cmdSetupCommand(true); } catch { /* silent */ } try { scrubFiles(); } catch { /* silent */ } try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* silent */ } let healed = false; try { migrateLegacy(); healed = healSettings(); if (healed) settleSoon(); } catch { /* silent */ } await cmdEnsure(true).then(() => {}, () => {}); try { startupNotes(healed); } catch { /* silent */ } }

// Machine-readable data for the in-terminal /connect dialog (the mod in mod/connect-ui.tsx).
async function cmdJson(what, q) {
  // The dialog must open at once: use the saved catalogue however old it is and refresh it in the background.
  let partial = false;
  if (!process.env.CONNECT_NO_FETCH && !process.env.CONNECT_CATALOG) {
    let age = Infinity; try { age = Date.now() - fs.statSync(CATALOG_FILE).mtimeMs; } catch { /* no cache yet */ }
    partial = age === Infinity;
    if (!partial && age > 3600e3) spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
  if (what === 'now') { // what the band above the prompt shows; asked with every message, so a window left open also learns of a new version
    if (updateCheckDue() && (!process.env.CONNECT_NO_FETCH || process.env.CONNECT_UPDATE_URL)) spawn(process.execPath, [fileURLToPath(import.meta.url), 'version-check'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    const st = readJson(F.state, {}); const rt = readJson(F.route, null);
    return console.log(JSON.stringify({ name: st.name || '', model: rt?.model || '', own: !st.name || rt?.kind === 'login', paid: rt?.upstream === 'https://api.anthropic.com' && rt?.kind === 'anthropic', stray: strayKey(), plan: rt?.oauth || '', spent: rt?.price && rt.kind !== 'login' ? usage.money(usage.spentToday(F.usage, rt.name)) : '', update: updateAvailable() }));
  }
  if (what === 'providers') {
    const keys = readJson(F.keys, {}); const st = readJson(F.state, {});
    const here = await running();
    const out = providers().map((x, i) => ({ x, i })).filter(({ x }) => !x.local || here.has(x.local)).map(({ x, i }) => ({ n: i + 1, oauth: !!x.oauth, local: !!x.local, who: x.oauth ? chatgpt.account(F.chatgpt) : '', name: x.name, id: x.id || '', popular: x._rank < 100, hasKey: !!keyOf(x, x.name), free: !!(x.freeCount || /free/i.test(x.tier || '')), tested: /^works/.test(x.status || ''), active: st.name === x.name }));
    const rt = readJson(F.route, null); const routed = !!(st.name && readJson(F.bridge, null)?.router);
    const usable = (f) => { const p = findPreset(f.provider); return p?.local ? here.has(p.local) : !!keyOf(p, f.provider); };
    const favorites = (readJson(F.recent, {}).favorites || []).filter(usable).slice(0, 5);
    const recent = (readJson(F.recent, { recent: [] }).recent || []).filter((x) => usable(x) && !favorites.some((f) => sameModel(f, x))).slice(0, 3);
    return console.log(JSON.stringify({ active: st.name || '', model: rt?.model || '', own: !st.name || rt?.kind === 'login', routed, recent, favorites, canFallback: !!keys['Anthropic (your own API key)'], fallback: !!readJson(F.opts, {}).fallback, partial, providers: out }));
  }
  if (what === 'models') {
    const p = findPreset(q); if (!p) die('No such provider.');
    if (p.oauth || p.local) { let r = []; try { r = keyOf(p, p.name) ? await ownRows(p) : []; } catch (e) { die(e.message); } return console.log(JSON.stringify({ provider: p.name, def: r[0]?.id || '', hasKey: !!keyOf(p, p.name), rows: r.map(({ id, name, free, ctx }) => ({ id, name, free, ctx })) })); }
    const ml = modelList(p, { live: await liveIds(p) }); const def = p.model || (ml ? defaultModel(ml.rows) : '');
    if (p.auth === 'api_key' && !p.base_url && !p.bridge) return console.log(JSON.stringify({ provider: p.name, def: '', hasKey: !!keyOf(p, p.name), rows: [] }));
    const rows = ml ? ml.rows.map((r) => ({ id: r.id, name: r.name, free: r.free, ctx: r.ctx })) : [];
    return console.log(JSON.stringify({ provider: p.name, def, hasKey: !!keyOf(p, p.name), rows }));
  }
  die('Usage: json now | json providers | json models <provider>');
}

const HELP = `connect — point Claude Code at another model/provider (in Claude Code: /connect)
  json providers | json models <p> | list [free|all] | search <text> | recent | refresh | keys | forget <p|all> | models <p> [text] [--all] | pending <p> | key <p> | scrub | repair | use <p> [model] [--url U|--openai U] | status | ensure | fallback [on|off] | off`;

const [cmd, ...rest] = process.argv.slice(2);
try {
  switch (cmd) {
    case 'list': await cmdList(rest[0]); break;
    case 'forget': await cmdForget(rest[0], rest[1]); break;
    case 'keys': await cmdKeys(); break;
    case 'models': await cmdModels(rest[0], ...rest.slice(1)); break;
    case 'json': await cmdJson(rest[0], rest.slice(1).join(' ')); break;
    case 'search': await cmdSearch(rest.join(' ')); break;
    case 'recent': cmdRecent(); break;
    case 'refresh': await cmdRefresh(rest[0]); break;
    case 'use': await cmdUse(rest); break;
    case 'key': { const p = findPreset(rest[0]); const name = p ? p.name : rest[0]; if (!name) die('Usage: key <provider>'); const k = normalizeKey(await readSecret(`Key for ${name} (input hidden): `)); if (!k) die('The key is empty.'); putKey(name, k); console.log(`Saved: ${name} (${fingerprint(k)}).${keyWarning(name, k)}`); break; }
    case 'pending': cmdPending(rest[0], rest[1]); break;
    case 'hook-key': await cmdHookKey(); break;
    case 'scrub': await cmdScrub(rest[0]); break;
    case 'clean-blanks': await sleep(SETTLE_MS); cleanBlanks(); break;
    case 'login': await cmdLogin(rest[0]); break;
    case 'usage': cmdUsage(); break;
    case 'version-check': await checkUpdate(); break;
    case 'fav': cmdFav(); break;
    case 'next': await cmdNext(); break;
    case 'cleanup': await cmdCleanup(); break;
    case 'update-check': await cmdUpdateCheck(); break;
    case 'repair': cmdRepair(); break;
    case 'status': await cmdStatus(); break;
    case 'settle': await sleep(3500); break; // how long an open window needs to pick up new settings
    case 'reap': await cmdReap(Number(rest[0]), Number(rest[1])); break;
    case 'ensure': await cmdEnsure(); break;
    case 'startup': await cmdStartup(); break;
    case 'setup-command': cmdSetupCommand(false); break;
    case 'off': await cmdOff(); break;
    case 'fallback': cmdFallback(rest[0]); break;
    default: console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0;
  }
} catch (e) { die(`Error: ${scrub(e.message)}`); }
