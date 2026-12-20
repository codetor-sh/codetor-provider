#!/usr/bin/env node
// connect — switches Claude Code's model to another provider (the engine behind the /connect command).
// Zero-dependency Node 18+. Meant for Windows, macOS and Linux (no shell/stty/ps).
// Keys never enter the chat: `/connect-key <key>` in Claude Code (a hook intercepts it before the model) or a hidden prompt in a terminal (`key`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readCatalogSync, refreshCatalog, deriveProviders, modelList, defaultModel, matchScore } from './catalog.mjs';
import { pfetch, hasProxy, localNoProxy } from './net.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CFG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SETTINGS = path.join(CFG_DIR, 'settings.json');
const DATA = process.env.CONNECT_DATA_DIR || path.join(CFG_DIR, 'connect');
const F = { keys: path.join(DATA, 'keys.json'), state: path.join(DATA, 'state.json'), bridge: path.join(DATA, 'bridge.json'), log: path.join(DATA, 'bridge.log'), pending: path.join(DATA, 'pending.json'), recent: path.join(DATA, 'model.json'), scrub: path.join(DATA, 'scrub.json'), blank: path.join(DATA, 'blank.json'), backup: path.join(CFG_DIR, 'settings.json.connect.bak') };
const PRESETS = process.env.CONNECT_PRESETS || path.join(ROOT, 'providers.json');
const CATALOG_FILE = process.env.CONNECT_CATALOG || path.join(DATA, 'models.json');
const BRIDGE_JS = process.env.CONNECT_BRIDGE || path.join(ROOT, 'bridge', 'codetor-bridge.mjs');
const ADVISOR_OFF = { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }; // Anthropic's server-side tool makes third-party providers return HTTP 422
const MANAGED_DEFAULT = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL'];

const die = (m) => { console.error(m); process.exit(1); };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); try { fs.chmodSync(f, 0o600); } catch { /* Windows */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- providers ----------
let _P = null; // derived list: hand-tested presets + the models.dev catalogue (OpenCode's source), cached on disk
const providers = () => _P ?? (_P = deriveProviders(readCatalogSync(CATALOG_FILE), readJson(PRESETS, { providers: [] }).providers));
async function ensureCatalog(force = false) { const r = await refreshCatalog(CATALOG_FILE, { force }); if (r.ok && !r.cached) _P = null; return r; }
function findPreset(q) {
  const list = providers(); if (!q) return null; const s = String(q).trim().toLowerCase();
  if (/^\d+$/.test(s)) return list[Number(s) - 1] || null;
  return list.find((x) => x.id === s || x.name.toLowerCase() === s) || list.find((x) => x.name.toLowerCase().startsWith(s) || (x.id || '').startsWith(s)) || list.find((x) => x.name.toLowerCase().includes(s)) || null;
}
const host = (u) => { try { return new URL(u).host; } catch { return u; } };

// ---------- key store ----------
const getKey = (name) => readJson(F.keys, {})[name] || '';
const putKey = (name, key) => { const d = readJson(F.keys, {}); d[name] = key; writeJson(F.keys, d); };
// like OpenCode: a provider also counts as connected when one of its env vars (e.g. GROQ_API_KEY) is set
const envKey = (p) => { for (const n of p?.keyEnv || []) if (process.env[n]) return { key: process.env[n], from: n }; return null; };
const keyOf = (p, name) => getKey(name) || envKey(p)?.key || '';
function recordRecent(name, model) { const d = readJson(F.recent, { recent: [] }); writeJson(F.recent, { ...d, recent: [{ provider: name, model }, ...(d.recent || []).filter((r) => !(r.provider === name && r.model === model))].slice(0, 10) }); }

// ---------- network ----------
const headers = (key, auth) => ({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(auth === 'api_key' ? { 'x-api-key': key } : { authorization: `Bearer ${key}`, 'x-api-key': key }) });
const scrub = (s, ...secrets) => secrets.filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s));
async function probe(url, key, model, auth) {
  try {
    const r = await pfetch(`${url.replace(/\/+$/, '')}/v1/messages`, { method: 'POST', headers: headers(key, auth), body: JSON.stringify({ model: model.replace(/\[.*$/, ''), max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }), signal: AbortSignal.timeout(40000) });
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
// are deleted at the next launch (cleanBlanks).
const val = (v) => (v === undefined || v === null || v === '' ? null : v);
function blankKey(env, k) { env[k] = ''; const b = readJson(F.blank, []); if (!b.includes(k)) writeJson(F.blank, [...b, k]); }
function cleanBlanks() {
  if (readJson(F.state, null)) return; const b = readJson(F.blank, null); if (!b) return;
  const cfg = readJson(SETTINGS, {}); let n = 0;
  for (const k of b) if (cfg.env && cfg.env[k] === '') { delete cfg.env[k]; n++; }
  if (n) { if (!Object.keys(cfg.env).length) delete cfg.env; writeJson(SETTINGS, cfg); }
  try { fs.unlinkSync(F.blank); } catch { /* not present */ }
}
function applySettings({ name, url, key, auth, model, small, extra }) {
  const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {};
  const st = readJson(F.state, {}); const prev = st.previous || {};
  const useKey = auth === 'api_key';
  const want = { ANTHROPIC_BASE_URL: url || null, ANTHROPIC_AUTH_TOKEN: useKey ? null : key, ANTHROPIC_API_KEY: useKey ? key : null, ANTHROPIC_MODEL: model || null, ANTHROPIC_SMALL_FAST_MODEL: small || null, ...(extra || {}) };
  // restore keys the previous provider wrote and the new one does not need (leave no leftovers)
  for (const k of st.managed || []) if (!(k in want)) { if (prev[k] == null) blankKey(cfg.env, k); else cfg.env[k] = prev[k]; delete prev[k]; }
  for (const [k, v] of Object.entries(want)) { if (!(k in prev)) prev[k] = val(cfg.env[k]) ?? (/^no_proxy$/i.test(k) ? val(process.env[k]) : null); if (val(v) === null) blankKey(cfg.env, k); else cfg.env[k] = String(v); }
  if (fs.existsSync(SETTINGS) && !fs.existsSync(F.backup)) fs.copyFileSync(SETTINGS, F.backup);
  writeJson(F.state, { previous: prev, managed: Object.keys(want), name });
  writeJson(SETTINGS, cfg);
}
function restoreSettings() {
  const st = readJson(F.state, null); const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {};
  // no provider recorded: still release windows that remember an old address (values the user set themselves are left alone)
  if (!st) { for (const k of MANAGED_DEFAULT) if (val(cfg.env[k]) === null) blankKey(cfg.env, k); writeJson(SETTINGS, cfg); return false; }
  for (const [k, v] of Object.entries(st.previous || {})) { if (val(v) === null) blankKey(cfg.env, k); else cfg.env[k] = v; }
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
async function bridgeStart({ name, upstream, port, model, key, token, fixedPort = false }) {
  if (!fs.existsSync(BRIDGE_JS)) die('Bridge file not found (codetor-bridge.mjs).');
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  token = token || crypto.randomBytes(16).toString('hex');
  // another bridge (e.g. left over from a different config folder) may already answer on this port: never reuse it, its token is not ours
  if (await health(port)) {
    if (fixedPort) die(`Port ${port} is already used by another bridge. Run: off, then pick the provider again.`);
    let free = 0; for (let q = port + 1; q <= port + 30 && !free; q++) if (!(await health(q))) free = q;
    if (!free) die(`No free port near ${port} for the bridge.`); port = free;
  }
  const out = fs.openSync(F.log, 'a', 0o600);
  const child = spawn(process.execPath, [BRIDGE_JS], { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, BRIDGE_PORT: String(port), BRIDGE_TOKEN: token, BRIDGE_UPSTREAM: upstream, BRIDGE_KEY: key, BRIDGE_DEFAULT_MODEL: model, BRIDGE_PIN: '1' } });
  child.unref();
  for (let i = 0; i < 50; i++) { if (await health(port) && pidAlive(child.pid)) break; if (i === 49) { try { process.kill(child.pid); } catch { /* */ } die(`Bridge did not start (port ${port} may be busy). Log: ${F.log}`); } await sleep(200); }
  writeJson(F.bridge, { name, upstream, port, model, token, pid: child.pid });
  return { token, port };
}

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
async function cmdScrub(delaySec) { if (delaySec) { await sleep(Number(delaySec) * 1000); scrubFiles(); await sleep(20000); } const n = scrubFiles(); if (process.stdout.isTTY || delaySec === undefined) console.log(`Scrubbed: ${n} place(s)`); }
function scrubSoon() { try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'scrub', '4'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* silent */ } }
async function cmdHookKey() { // stdin: Claude Code hook JSON ({prompt: "..."}). Unrelated prompts are left alone.
  let raw = ''; for await (const c of process.stdin) raw += c;
  // self-healing: a bridge that died is started again before this message goes out
  if (readJson(F.bridge, null) && !(await bridgeAlive())) spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'ensure'], { stdio: 'ignore', timeout: 15000, windowsHide: true });
  let prompt = ''; try { prompt = String(JSON.parse(raw).prompt || ''); } catch { return; }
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
async function cmdRefresh(arg) { const r = await ensureCatalog(arg === 'force'); console.log(r.ok ? (r.cached ? 'Catalogue is fresh (under an hour old).' : 'Catalogue updated.') : `Catalogue not updated (${r.reason}).`); }
async function cmdForget(q) {
  const keys = readJson(F.keys, {});
  if (!q) die('Usage: forget <provider> | forget all');
  if (q === 'all') { const n = Object.keys(keys).length; writeJson(F.keys, {}); await cmdOff(); console.log(`Deleted ${n} key(s). Claude Code is back on your own account.`); return; }
  const p = findPreset(q); const name = p ? p.name : q;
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

async function cmdModels(q, ...more) {
  await ensureCatalog();
  const p = findPreset(q); if (!p) die('No such provider.');
  const showAll = more.includes('--all'); const query = more.filter((a) => !a.startsWith('--')).join(' ');
  const ml = modelList(p, { all: showAll });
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
  // "Claude" = the user's own Claude account (/login). No key needed: we just restore the provider settings.
  if (isOwnClaude(q)) { await cmdOff(); if (args[1]) console.log(`Note: to pick a model, type /model in Claude Code (requested: ${args[1]}).`); return; }
  let model = '', urlArg = '', openai = '';
  for (let i = 1; i < args.length; i++) { if (args[i] === '--url') urlArg = args[++i] || ''; else if (args[i] === '--openai') openai = args[++i] || ''; else model = args[i]; }
  const p = findPreset(q); const name = p ? p.name : q;
  let url = urlArg || (p?.base_url ?? ''); const auth = p?.auth || 'bearer'; model = model || p?.model || (p && modelList(p) ? defaultModel(modelList(p).rows) : '');
  const extra = { ...(p ? p.env || {} : ADVISOR_OFF) };
  let bridge = p?.bridge ? { upstream: p.bridge.upstream, port: p.bridge.port || 18741 } : null;
  if (openai) bridge = { upstream: openai, port: 18741 };
  if (!url && auth !== 'api_key' && !bridge) die('A URL is required: --url https://... (Anthropic format) or --openai https://... (OpenAI format)');
  const key = keyOf(p, name); if (!key) die(`NO_KEY: no key for ${name}. The user must enter it: run pending "${name}", then the user types /connect-key <key>`);
  if (bridge && !model) die(`A model name is required: use "${name}" <model>`);
  let useKey = key, baseUrl = url, useAuth = auth;
  if (baseUrl && !bridge && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost))/.test(baseUrl)) die('The URL must start with https://.');
  // the working setup stays untouched until the new one has passed its check
  const old = readJson(F.bridge, null);
  if (bridge) { const st = await bridgeStart({ name, ...bridge, model, key }); useKey = st.token; bridge.port = st.port; baseUrl = `http://127.0.0.1:${bridge.port}`; useAuth = 'bearer'; }
  const r = await probe(baseUrl || 'https://api.anthropic.com', useKey, model || 'claude-sonnet-4-5', useAuth);
  if (r.status !== 200) {
    if (bridge) { await bridgeStop(); if (old) writeJson(F.bridge, old); }
    die(`Check failed: HTTP ${r.status} ${r.body}\nNothing was written.`);
  }
  if (!bridge) try { fs.unlinkSync(F.bridge); } catch { /* not present */ }
  // a provider's role map (opus/sonnet/haiku/subagent) follows the model the user picked
  if (p?.model && model !== p.model) for (const k of Object.keys(extra)) if (/_MODEL$/.test(k)) extra[k] = model;
  // behind a proxy Claude Code would send even 127.0.0.1 through it: exempt this computer
  if (hasProxy() && /^http:\/\/(127\.0\.0\.1|localhost)/.test(baseUrl)) { extra.NO_PROXY = localNoProxy(); extra.no_proxy = extra.NO_PROXY; }
  applySettings({ name, url: baseUrl, key: useKey, auth: useAuth, model, small: p?.small_model, extra });
  retireBridge(old);
  if (model) recordRecent(name, model);
  console.log(`OK: ${name}${model ? ` (model: ${model})` : ''} — check passed. The conversation can continue in the same window.`);
  if (bridge) console.log(`Bridge running (127.0.0.1:${bridge.port} → ${host(bridge.upstream)}). If it stops: ensure`);
  console.log('To go back: off');
}

async function cmdOff() {
  const old = readJson(F.bridge, null); const had = restoreSettings();
  try { fs.unlinkSync(F.bridge); } catch { /* not present */ }
  retireBridge(old);
  console.log(had ? 'Restored: Claude Code works with Anthropic again.' : 'Already in default mode.');
}

async function cmdStatus() {
  const st = readJson(F.state, null); const e = readJson(SETTINGS, {}).env || {};
  if (!st) console.log('Active: Anthropic (default). No provider configured.');
  else { console.log(`Active: ${st.name}`); console.log(`  url  : ${e.ANTHROPIC_BASE_URL || 'api.anthropic.com (default)'}`); console.log(`  model: ${e.ANTHROPIC_MODEL || '(Claude Code default)'}`); console.log(`  key  : ${e.ANTHROPIC_AUTH_TOKEN || e.ANTHROPIC_API_KEY ? 'set (not shown)' : 'NONE'}`); }
  const b = readJson(F.bridge, null); if (b) console.log(`  bridge: ${await bridgeAlive() ? `running (port ${b.port}, ${b.name})` : 'STOPPED → ensure'}`);
}

async function cmdEnsure() {
  const b = readJson(F.bridge, null); if (!b) return; // no bridge in use: silent
  if (await bridgeAlive()) return;
  const key = keyOf(findPreset(b.name), b.name); if (!key) die(`NO_KEY: ${b.name}`);
  try { fs.unlinkSync(F.bridge); } catch { /* */ }
  await bridgeStart({ name: b.name, upstream: b.upstream, port: b.port, model: b.model, key, token: b.token, fixedPort: true });
  console.log(`Bridge restored (port ${b.port}).`);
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
async function cmdStartup() { try { cleanBlanks(); } catch { /* silent */ } try { cmdSetupCommand(true); } catch { /* silent */ } try { scrubFiles(); } catch { /* silent */ } try { spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* silent */ } await cmdEnsure().catch(() => {}); }

// Machine-readable data for the in-terminal /connect dialog (the mod in mod/connect-ui.tsx).
async function cmdJson(what, q) {
  // The dialog must open at once: use the saved catalogue however old it is and refresh it in the background.
  let partial = false;
  if (!process.env.CONNECT_NO_FETCH && !process.env.CONNECT_CATALOG) {
    let age = Infinity; try { age = Date.now() - fs.statSync(CATALOG_FILE).mtimeMs; } catch { /* no cache yet */ }
    partial = age === Infinity;
    if (!partial && age > 3600e3) spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
  if (what === 'providers') {
    const keys = readJson(F.keys, {}); const st = readJson(F.state, {});
    const out = providers().map((x, i) => ({ n: i + 1, name: x.name, id: x.id || '', popular: x._rank < 100, hasKey: !!(keys[x.name] || envKey(x)), free: !!(x.freeCount || /free/i.test(x.tier || '')), tested: /^works/.test(x.status || ''), active: st.name === x.name }));
    return console.log(JSON.stringify({ active: st.name || '', partial, providers: out }));
  }
  if (what === 'models') {
    const p = findPreset(q); if (!p) die('No such provider.');
    const ml = modelList(p); const def = p.model || (ml ? defaultModel(ml.rows) : '');
    const rows = ml ? ml.rows.map((r) => ({ id: r.id, name: r.name, free: r.free, ctx: r.ctx })) : [];
    return console.log(JSON.stringify({ provider: p.name, def, hasKey: !!keyOf(p, p.name), rows }));
  }
  die('Usage: json providers | json models <provider>');
}

const HELP = `connect — point Claude Code at another model/provider (in Claude Code: /connect)
  json providers | json models <p> | list [free|all] | search <text> | recent | refresh | keys | forget <p|all> | models <p> [text] [--all] | pending <p> | key <p> | scrub | use <p> [model] [--url U|--openai U] | status | ensure | off`;

const [cmd, ...rest] = process.argv.slice(2);
try {
  switch (cmd) {
    case 'list': await cmdList(rest[0]); break;
    case 'forget': await cmdForget(rest[0]); break;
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
    case 'status': await cmdStatus(); break;
    case 'settle': await sleep(3500); break; // how long an open window needs to pick up new settings
    case 'reap': await cmdReap(Number(rest[0]), Number(rest[1])); break;
    case 'ensure': await cmdEnsure(); break;
    case 'startup': await cmdStartup(); break;
    case 'setup-command': cmdSetupCommand(false); break;
    case 'off': await cmdOff(); break;
    default: console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0;
  }
} catch (e) { die(`Error: ${scrub(e.message)}`); }
