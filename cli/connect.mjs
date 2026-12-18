#!/usr/bin/env node
// connect — Claude Code-un modelini başqa provayderə bağlayır (/connect əmrinin mühərriki).
// Asılılıqsız Node 18+. Windows, macOS və Linux üçün nəzərdə tutulub (shell/stty/ps istifadə etmir).
// Açarlar söhbətə düşmür: terminalda gizli sahə (`key`) və ya yerli brauzer formu (`key-form`) ilə daxil edilir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CFG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SETTINGS = path.join(CFG_DIR, 'settings.json');
const DATA = process.env.CONNECT_DATA_DIR || path.join(CFG_DIR, 'connect');
const F = { keys: path.join(DATA, 'keys.json'), state: path.join(DATA, 'state.json'), bridge: path.join(DATA, 'bridge.json'), log: path.join(DATA, 'bridge.log'), form: path.join(DATA, 'form.json'), backup: path.join(CFG_DIR, 'settings.json.connect.bak') };
const PRESETS = process.env.CONNECT_PRESETS || path.join(ROOT, 'providers.json');
const BRIDGE_JS = process.env.CONNECT_BRIDGE || path.join(ROOT, 'bridge', 'codetor-bridge.mjs');
const ADVISOR_OFF = { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }; // Anthropic-in server aləti üçüncü tərəfdə HTTP 422 verir
const MANAGED_DEFAULT = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL'];

const die = (m) => { console.error(m); process.exit(1); };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify(o, null, 2), { mode: 0o600 }); try { fs.chmodSync(f, 0o600); } catch { /* Windows */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- provayderlər ----------
const providers = () => readJson(PRESETS, { providers: [] }).providers;
function findPreset(q) {
  const list = providers(); if (!q) return null;
  const s = String(q).toLowerCase();
  const i = /^\d+$/.test(s) ? Number(s) - 1 : list.findIndex((x) => x.name.toLowerCase().startsWith(s) || x.name.toLowerCase().includes(s));
  return i >= 0 && i < list.length ? list[i] : null;
}
const host = (u) => { try { return new URL(u).host; } catch { return u; } };

// ---------- açar anbarı ----------
const getKey = (name) => readJson(F.keys, {})[name] || '';
const putKey = (name, key) => { const d = readJson(F.keys, {}); d[name] = key; writeJson(F.keys, d); };

// ---------- şəbəkə ----------
const headers = (key, auth) => ({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(auth === 'api_key' ? { 'x-api-key': key } : { authorization: `Bearer ${key}`, 'x-api-key': key }) });
const scrub = (s, ...secrets) => secrets.filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s));
async function probe(url, key, model, auth) {
  try {
    const r = await fetch(`${url.replace(/\/+$/, '')}/v1/messages`, { method: 'POST', headers: headers(key, auth), body: JSON.stringify({ model: model.replace(/\[.*$/, ''), max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }), signal: AbortSignal.timeout(40000) });
    return { status: r.status, body: scrub((await r.text()).slice(0, 300), key) };
  } catch (e) { return { status: 0, body: scrub(e.message, key) }; }
}
async function listModels(url, key, auth) {
  try { const r = await fetch(`${url.replace(/\/+$/, '')}/v1/models?limit=100`, { headers: headers(key, auth), signal: AbortSignal.timeout(20000) }); if (!r.ok) return []; return ((await r.json()).data || []).map((m) => m.id); } catch { return []; }
}
async function listModelsUp(upstream, key) {
  try { const r = await fetch(`${upstream.replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) }); if (!r.ok) return []; const j = await r.json(); return (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean); } catch { return []; }
}
const isFree = (m) => /(-|:)free$/i.test(m);

// ---------- settings.json ----------
function applySettings({ name, url, key, auth, model, small, extra }) {
  const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {};
  const st = readJson(F.state, {}); const prev = st.previous || {};
  const useKey = auth === 'api_key';
  const want = { ANTHROPIC_BASE_URL: url || null, ANTHROPIC_AUTH_TOKEN: useKey ? null : key, ANTHROPIC_API_KEY: useKey ? key : null, ANTHROPIC_MODEL: model || null, ANTHROPIC_SMALL_FAST_MODEL: small || null, ...(extra || {}) };
  // əvvəlki provayderin yazdığı, indi lazım olmayan açarları köhnə dəyərinə qaytar (qalıq qalmasın)
  for (const k of st.managed || []) if (!(k in want)) { if (prev[k] == null) delete cfg.env[k]; else cfg.env[k] = prev[k]; delete prev[k]; }
  for (const [k, v] of Object.entries(want)) { if (!(k in prev)) prev[k] = cfg.env[k] === undefined ? null : cfg.env[k]; if (v === null || v === undefined) delete cfg.env[k]; else cfg.env[k] = String(v); }
  if (fs.existsSync(SETTINGS) && !fs.existsSync(F.backup)) fs.copyFileSync(SETTINGS, F.backup);
  writeJson(F.state, { previous: prev, managed: Object.keys(want), name });
  writeJson(SETTINGS, cfg);
}
function restoreSettings() {
  const st = readJson(F.state, null); if (!st) return false;
  const cfg = readJson(SETTINGS, {}); cfg.env = cfg.env || {};
  for (const [k, v] of Object.entries(st.previous || {})) { if (v === null) delete cfg.env[k]; else cfg.env[k] = v; }
  if (!Object.keys(cfg.env).length) delete cfg.env;
  writeJson(SETTINGS, cfg); try { fs.unlinkSync(F.state); } catch { /* yoxdur */ }
  return true;
}

// ---------- körpü (OpenAI/Gemini çeviricisi) ----------
async function health(port) { try { return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } }
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function bridgeAlive() { const b = readJson(F.bridge, null); return !!(b && pidAlive(b.pid) && await health(b.port)); }
async function bridgeStop() {
  const b = readJson(F.bridge, null);
  if (b && pidAlive(b.pid) && await health(b.port)) { try { process.kill(b.pid); } catch { /* artıq yoxdur */ } await sleep(300); }
  try { fs.unlinkSync(F.bridge); } catch { /* yoxdur */ }
}
async function bridgeStart({ name, upstream, port, model, key, token }) {
  if (!fs.existsSync(BRIDGE_JS)) die('Körpü faylı tapılmadı (codetor-bridge.mjs).');
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  token = token || crypto.randomBytes(16).toString('hex');
  const out = fs.openSync(F.log, 'a', 0o600);
  const child = spawn(process.execPath, [BRIDGE_JS], { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, BRIDGE_PORT: String(port), BRIDGE_TOKEN: token, BRIDGE_UPSTREAM: upstream, BRIDGE_KEY: key, BRIDGE_DEFAULT_MODEL: model } });
  child.unref();
  for (let i = 0; i < 50; i++) { if (await health(port) && pidAlive(child.pid)) break; if (i === 49) { try { process.kill(child.pid); } catch { /* */ } die(`Körpü başlamadı (port ${port} məşğul ola bilər). Loq: ${F.log}`); } await sleep(200); }
  writeJson(F.bridge, { name, upstream, port, model, token, pid: child.pid });
  return token;
}

// ---------- gizli daxiletmə (terminal) ----------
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

// ---------- brauzer formu (açar söhbətə düşmür) ----------
function openBrowser(url) {
  if (process.env.CONNECT_NO_BROWSER) return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); } catch { /* əl ilə aç */ }
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px system-ui;max-width:460px;margin:12vh auto;padding:0 20px;color:#222}input,button{font:inherit;width:100%;padding:11px;margin-top:10px;box-sizing:border-box}button{background:#d97757;color:#fff;border:0;border-radius:8px;cursor:pointer}small{color:#666}</style>${body}`;

async function runFormServer(name) { // detached uşaq proses: bir dəfəlik yerli server
  const secret = crypto.randomBytes(18).toString('hex'); let done = false;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const okHost = req.headers.host === `127.0.0.1:${server.address().port}`;
    if (!okHost || u.pathname !== `/k/${secret}`) { res.writeHead(404); return res.end('yoxdur'); }
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(page('API açarı', `<h3>${esc(name)} üçün API açarı</h3><form method="post"><input name="key" type="password" autocomplete="off" autofocus required placeholder="Açarı bura yapışdır"><button>Saxla</button></form><small>Açar yalnız bu kompüterdə saxlanır, söhbətə və internetə göndərilmir. Sonra bu pəncərəni bağla.</small>`)); }
    if (req.method === 'POST' && !done) {
      if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${server.address().port}`) { res.writeHead(403); return res.end('rədd'); }
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > 20000) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        const key = (new URLSearchParams(Buffer.concat(chunks).toString()).get('key') || '').trim();
        if (!key) { res.writeHead(400); return res.end('boşdur'); }
        putKey(name, key); done = true;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page('Saxlandı', '<h3>Saxlandı ✓</h3><p>Bu pəncərəni bağlaya bilərsən və Claude Code-a qayıdırsan.</p>'));
        setTimeout(() => process.exit(0), 800);
      });
      return;
    }
    res.writeHead(410); res.end('artıq istifadə olunub');
  });
  server.listen(0, '127.0.0.1', () => { writeJson(F.form, { url: `http://127.0.0.1:${server.address().port}/k/${secret}`, pid: process.pid }); });
  setTimeout(() => process.exit(0), 10 * 60 * 1000); // 10 dəqiqədən sonra özü bağlanır
}

async function cmdKeyForm(q) {
  const p = findPreset(q); const name = p ? p.name : q; if (!name) die('İstifadə: key-form <provayder>');
  try { fs.unlinkSync(F.form); } catch { /* yoxdur */ }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '__form', name], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }); child.unref();
  let info = null; for (let i = 0; i < 50 && !info; i++) { await sleep(100); info = readJson(F.form, null); }
  if (!info) die('Form açıla bilmədi.');
  openBrowser(info.url);
  console.log(`FORM_AÇILDI: brauzerdə açar formu açıldı (${name}). Açılmasa bu ünvanı əl ilə aç: ${info.url}`);
  console.log('İstifadəçi açarı yazıb "Saxla" basandan sonra davam et. Yoxlamaq üçün: keys');
}

// ---------- əmrlər ----------
async function cmdList() {
  const keys = readJson(F.keys, {});
  providers().forEach((x, i) => console.log(`${i + 1}) ${x.name}  ${x.base_url ? host(x.base_url) : x.bridge ? 'körpü → ' + host(x.bridge.upstream) : 'api.anthropic.com'}  [${x.tier || '?'} · ${x.status}]${keys[x.name] ? '  ✓ açar var' : ''}`));
}
async function cmdKeys() { const keys = readJson(F.keys, {}); providers().forEach((x, i) => console.log(`${i + 1}) ${x.name}: ${keys[x.name] ? 'açar VAR' : 'açar yoxdur'}`)); }

async function cmdModels(q) {
  const p = findPreset(q); if (!p) die('Belə provayder yoxdur.');
  const key = getKey(p.name); if (!key) die(`AÇAR_YOXDUR: ${p.name} üçün açar lazımdır (key-form).`);
  if (p.model) console.log(`ÖNERİLƏN (provayderin rəsmi): ${p.model}`);
  const ids = p.bridge ? await listModelsUp(p.bridge.upstream, key) : await listModels(p.base_url || 'https://api.anthropic.com', key, p.auth || 'bearer');
  if (!ids.length) return console.log('(servis model siyahısı vermir — adı özün yaz)');
  const rest = ids.filter((m) => !isFree(m));
  ids.filter(isFree).forEach((m) => console.log(`${m}  [FREE]`)); rest.slice(0, 40).forEach((m) => console.log(m));
  if (rest.length > 40) console.log(`... və daha ${rest.length - 40} model`);
}

async function cmdUse(args) {
  const q = args[0]; if (!q) die('İstifadə: use <provayder> [model] [--url ÜNVAN | --openai ÜNVAN]');
  let model = '', urlArg = '', openai = '';
  for (let i = 1; i < args.length; i++) { if (args[i] === '--url') urlArg = args[++i] || ''; else if (args[i] === '--openai') openai = args[++i] || ''; else model = args[i]; }
  const p = findPreset(q); const name = p ? p.name : q;
  let url = urlArg || (p?.base_url ?? ''); const auth = p?.auth || 'bearer'; model = model || p?.model || '';
  const extra = { ...(p ? p.env || {} : ADVISOR_OFF) };
  let bridge = p?.bridge ? { upstream: p.bridge.upstream, port: p.bridge.port || 18741 } : null;
  if (openai) bridge = { upstream: openai, port: 18741 };
  if (!url && auth !== 'api_key' && !bridge) die('Ünvan lazımdır: --url https://... (Anthropic formatlı) və ya --openai https://... (OpenAI formatlı)');
  const key = getKey(name); if (!key) die(`AÇAR_YOXDUR: ${name} üçün açar yoxdur. İstifadəçi açarı formda yazmalıdır: key-form "${name}"`);
  if (bridge && !model) die(`Model adı lazımdır: use "${name}" <model>`);
  let useKey = key, baseUrl = url, useAuth = auth;
  await bridgeStop();
  if (bridge) { useKey = await bridgeStart({ name, ...bridge, model, key }); baseUrl = `http://127.0.0.1:${bridge.port}`; useAuth = 'bearer'; }
  if (baseUrl && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost))/.test(baseUrl)) { await bridgeStop(); die('Ünvan https:// ilə başlamalıdır.'); }
  const r = await probe(baseUrl || 'https://api.anthropic.com', useKey, model || 'claude-sonnet-4-5', useAuth);
  if (r.status !== 200) { await bridgeStop(); die(`Yoxlama alınmadı: HTTP ${r.status} ${r.body}\nYazılmadı.`); }
  applySettings({ name, url: baseUrl, key: useKey, auth: useAuth, model, small: p?.small_model, extra });
  console.log(`TAMAM: ${name}${model ? ` (model: ${model})` : ''} — yoxlama işləyir. Söhbət eyni pəncərədə davam edə bilər.`);
  if (bridge) console.log(`Körpü işləyir (127.0.0.1:${bridge.port} → ${host(bridge.upstream)}). Dayansa: ensure`);
  console.log('Geri qaytarmaq: off');
}

async function cmdOff() { await bridgeStop(); console.log(restoreSettings() ? 'Geri qaytarıldı: Claude Code yenə Anthropic ilə işləyir.' : 'Artıq standart rejimdədir.'); }

async function cmdStatus() {
  const st = readJson(F.state, null); const e = readJson(SETTINGS, {}).env || {};
  if (!st) console.log('Aktiv: Anthropic (standart). Provayder ayarlanmayıb.');
  else { console.log(`Aktiv: ${st.name}`); console.log(`  ünvan: ${e.ANTHROPIC_BASE_URL || 'api.anthropic.com (standart)'}`); console.log(`  model: ${e.ANTHROPIC_MODEL || '(Claude Code-un seçimi)'}`); console.log(`  açar : ${e.ANTHROPIC_AUTH_TOKEN || e.ANTHROPIC_API_KEY ? 'yazılıb (göstərilmir)' : 'YOXDUR'}`); }
  const b = readJson(F.bridge, null); if (b) console.log(`  körpü: ${await bridgeAlive() ? `işləyir (port ${b.port}, ${b.name})` : 'DAYANIB → ensure'}`);
}

async function cmdEnsure() {
  const b = readJson(F.bridge, null); if (!b) return; // körpü istifadə olunmur: səssiz
  if (await bridgeAlive()) return;
  const key = getKey(b.name); if (!key) die(`AÇAR_YOXDUR: ${b.name}`);
  try { fs.unlinkSync(F.bridge); } catch { /* */ }
  await bridgeStart({ name: b.name, upstream: b.upstream, port: b.port, model: b.model, key, token: b.token });
  console.log(`Körpü bərpa olundu (port ${b.port}).`);
}

// Plugin əmri /connect:connect adı ilə qeydə düşür. Çılpaq /connect üçün adi (istifadəçi səviyyəli) əmr faylı yazılır.
// Yalnız bizim işarəli fayl yenilənir: istifadəçinin öz connect.md faylına toxunulmur.
const MARK = '<!-- connect-plugin:managed -->';
function cmdSetupCommand(quiet) {
  const src = path.join(ROOT, 'commands', 'connect.md'); if (!fs.existsSync(src)) return;
  const abs = path.join(ROOT, 'cli', 'connect.mjs').replace(/\\/g, '/');
  let body = fs.readFileSync(src, 'utf8').split('${CLAUDE_PLUGIN_ROOT}/cli/connect.mjs').join(abs);
  body = body.replace(/^---\n([\s\S]*?)\n---\n/, (m, fm) => `---\n${fm}\n---\n${MARK}\n`);
  const dest = path.join(CFG_DIR, 'commands', 'connect.md');
  const cur = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
  if (cur !== null && !cur.includes(MARK)) { if (!quiet) console.log('connect.md artıq var (bizim deyil), toxunulmadı.'); return; }
  if (cur === body) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, body);
  if (!quiet) console.log(`Yazıldı: ${dest} (çılpaq /connect)`);
}
async function cmdStartup() { try { cmdSetupCommand(true); } catch { /* səssiz */ } await cmdEnsure().catch(() => {}); }

const HELP = `connect — Claude Code-un modelini bağla (Claude Code-da: /connect)
  list | keys | models <p> | key-form <p> | key <p> | use <p> [model] [--url U|--openai U] | status | ensure | off`;

const [cmd, ...rest] = process.argv.slice(2);
try {
  switch (cmd) {
    case 'list': await cmdList(); break;
    case 'keys': await cmdKeys(); break;
    case 'models': await cmdModels(rest[0]); break;
    case 'use': await cmdUse(rest); break;
    case 'key': { const p = findPreset(rest[0]); const name = p ? p.name : rest[0]; if (!name) die('İstifadə: key <provayder>'); const k = await readSecret(`${name} üçün açar (görünməyəcək): `); if (!k) die('Açar boşdur.'); putKey(name, k); console.log(`Saxlandı: ${name}`); break; }
    case 'key-form': await cmdKeyForm(rest[0]); break;
    case '__form': await runFormServer(rest[0]); break;
    case 'status': await cmdStatus(); break;
    case 'ensure': await cmdEnsure(); break;
    case 'startup': await cmdStartup(); break;
    case 'setup-command': cmdSetupCommand(false); break;
    case 'off': await cmdOff(); break;
    default: console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0;
  }
} catch (e) { die(`Xəta: ${scrub(e.message)}`); }
