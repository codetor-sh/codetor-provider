// catalog — provider/model catalogue for /connect, modelled on OpenCode: the open models.dev catalogue
// (https://models.dev/api.json), cached on disk and refreshed at most hourly. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { pfetch } from './net.mjs';

export const CATALOG_URL = 'https://models.dev/api.json';
const ONE_HOUR = 3600 * 1000;

export function readCatalogSync(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

// Refresh the cache file if it is older than an hour. Failures are not fatal (the old cache stays).
export async function refreshCatalog(file, { force = false } = {}) {
  if (process.env.CONNECT_NO_FETCH || process.env.CONNECT_CATALOG) return { ok: false, reason: 'fetch disabled' };
  try { const st = fs.statSync(file); if (!force && Date.now() - st.mtimeMs < ONE_HOUR) return { ok: true, cached: true }; } catch { /* no cache yet */ }
  try {
    const r = await pfetch(CATALOG_URL, { headers: { 'user-agent': 'connect-plugin' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const text = await r.text(); JSON.parse(text); // must parse before it replaces the cache
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
    return { ok: true };
  } catch (e) { return { ok: false, reason: e.message }; }
}

// Providers needing special auth or a non-OpenAI wire format we cannot translate: hidden.
const SKIP = new Set(['github-copilot', 'amazon-bedrock', 'azure', 'azure-cognitive-services', 'google-vertex', 'google-vertex-anthropic', 'gitlab', 'sap-ai-core', 'cloudflare-workers-ai', 'cloudflare-ai-gateway', 'vercel']);
// Providers whose catalogue entry has no `api` field because the SDK knows the URL. All speak the OpenAI chat format.
const BASE = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com/v1', google: 'https://generativelanguage.googleapis.com/v1beta/openai', groq: 'https://api.groq.com/openai/v1', cerebras: 'https://api.cerebras.ai/v1', mistral: 'https://api.mistral.ai/v1', xai: 'https://api.x.ai/v1', deepinfra: 'https://api.deepinfra.com/v1/openai', togetherai: 'https://api.together.xyz/v1', perplexity: 'https://api.perplexity.ai' };
// Shown first, in this order (OpenCode puts its own picks, Anthropic, OpenAI and Google first).
export const POPULAR = ['anthropic', 'openai', 'chatgpt', 'google', 'deepseek', 'ollama', 'lmstudio', 'moonshotai', 'kimi-code-plan-global', 'openrouter', 'groq', 'cerebras', 'mistral', 'nvidia', 'zai'];

const hashPort = (id) => 18800 + ([...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 150);
export const isFreeModel = (m) => !!m && !!m.cost && m.cost.input === 0 && m.cost.output === 0;

function fromCatalog(id, p) {
  if (!p || SKIP.has(id)) return null;
  const base = (p.api && !/[${}]/.test(p.api)) ? p.api : BASE[id];
  if (!base) return null;
  const models = p.models || {}; const freeCount = Object.values(models).filter((m) => isFreeModel(m) && m.tool_call && m.status !== 'deprecated').length;
  const e = { id, name: p.name || id, keyEnv: p.env || [], models, doc: p.doc, tier: freeCount ? `free models: ${freeCount}` : 'paid', freeCount, status: 'untested', env: { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' } };
  if (p.npm === '@ai-sdk/anthropic') { e.base_url = base.replace(/\/v1\/?$/, ''); e.auth = id === 'anthropic' ? 'api_key' : 'bearer'; }
  else e.bridge = { upstream: base, port: hashPort(id) };
  return e;
}

// presets = the hand-tested entries of providers.json (they win over the catalogue, but inherit its models and env names).
export function deriveProviders(cat, presets) {
  const byId = new Map(); const out = [];
  if (cat) for (const [id, p] of Object.entries(cat)) { const e = fromCatalog(id, p); if (e) byId.set(id, e); }
  presets.forEach((x, i) => {
    const c = x.id ? byId.get(x.id) : null; if (x.id) byId.delete(x.id);
    const e = { ...(c || {}), ...x, keyEnv: c?.keyEnv || [], models: c?.models || null, freeCount: c?.freeCount || (/free/i.test(x.tier || '') ? 1 : 0) };
    if (x.base_url && !x.bridge) delete e.bridge; // speaks Anthropic's format itself: no translator in between
    const pop = x.id ? POPULAR.indexOf(x.id) : -1; e._rank = pop >= 0 ? pop : x.id ? 60 + i : 50 + i;
    out.push(e);
  });
  const rest = [...byId.values()].map((e) => ({ ...e, _rank: 100 })).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  // presets keep popular order; mock presets without ids keep file order
  out.sort((a, b) => a._rank - b._rank);
  return [...out, ...rest];
}

// Model list of one provider: deprecated hidden (unless still served), models without tool calling hidden (Claude Code needs tools), free first, then the newest.
// `live` = ids the provider serves to this key right now: a model the catalogue calls deprecated is still listed when it is in there.
const special = (m) => Number(/healthcare/i.test(m.id)); // editions for one field go after the general models
export function modelList(e, { all = false, live = null } = {}) {
  if (!e?.models) return null;
  const rows = []; let hidden = 0;
  for (const m of Object.values(e.models)) {
    if (m.status === 'deprecated' && !live?.has(m.id)) continue;
    if (!all && !m.tool_call) { hidden++; continue; }
    rows.push({ id: m.id, name: m.name || m.id, free: isFreeModel(m), tools: !!m.tool_call, ctx: m.limit?.context || 0, date: m.release_date || '' });
  }
  rows.sort((a, b) => (a.free === b.free ? special(a) - special(b) || b.date.localeCompare(a.date) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) : a.free ? -1 : 1));
  return { rows, hidden };
}

// OpenCode's default-model priority; falls back to the first paid tool-capable model, then the first model.
const PRIORITY = ['gpt-5', 'claude-sonnet-4', 'big-pickle', 'gemini-3-pro'];
export function defaultModel(rows) {
  if (!rows?.length) return '';
  for (const p of PRIORITY) { const m = rows.find((r) => r.id.includes(p)); if (m) return m.id; }
  return (rows.find((r) => !r.free) || rows[0]).id;
}

// 3 = prefix match, 2 = substring, 1 = letters in order (fuzzy), 0 = no match.
export function matchScore(text, q) {
  const t = String(text).toLowerCase(); const s = String(q).toLowerCase().trim(); if (!s) return 1;
  if (t.startsWith(s)) return 3; if (t.includes(s)) return 2;
  let i = 0; for (const ch of t) { if (ch === s[i]) i++; if (i === s.length) return 1; }
  return 0;
}
