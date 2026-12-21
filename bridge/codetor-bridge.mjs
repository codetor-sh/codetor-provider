#!/usr/bin/env node
// codetor-bridge: Anthropic /v1/messages  <->  OpenAI-compatible /chat/completions translator (zero dependencies, Node 18+).
// Lets Claude Code work with OpenAI, Gemini (its OpenAI-compatible endpoint), OpenRouter, Groq and so on.
// Listens on 127.0.0.1 only. The key is read only from the environment; it is never written to logs or responses.
import { pfetch } from '../cli/net.mjs';
import { accessToken, USAGE_URL } from '../cli/chatgpt.mjs';
import * as meter from '../cli/usage.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.BRIDGE_PORT || 18741);
const TOKEN = process.env.BRIDGE_TOKEN || '';
// Router mode (BRIDGE_ROUTE + BRIDGE_SECRET): Claude Code always talks to this one address and the route file says where a request goes.
// Switching provider only rewrites that file, so Claude Code's own settings and credential never change and the conversation stays the same one.
//   kind "login"     -> passed through untouched to Anthropic with the caller's own /login credential
//   kind "anthropic" -> Anthropic message format with a stored key (Anthropic API key, DeepSeek, ...)
//   kind "openai"    -> translated to an OpenAI-compatible service (OpenAI, Gemini, ...)
const ROUTE_FILE = process.env.BRIDGE_ROUTE || '';
const SECRET = process.env.BRIDGE_SECRET || '';
const USAGE_FILE = ROUTE_FILE ? path.join(path.dirname(ROUTE_FILE), 'usage.json') : '';
const CHATGPT_FILE = ROUTE_FILE ? path.join(path.dirname(ROUTE_FILE), 'chatgpt.json') : '';
let OAUTH = '', EFFORTS = [], PRICE = null; // from the route: ChatGPT sign-in, the thinking levels the model accepts, its list price
const ANTHROPIC = 'https://api.anthropic.com';
let KIND = 'openai', AUTH = 'bearer', SMALL = '', FALLBACK_KEY = '', NAME = '';
let UP = (process.env.BRIDGE_UPSTREAM || '').replace(/\/+$/, '');
let KEY = process.env.BRIDGE_KEY || '';
let DEFAULT_MODEL = process.env.BRIDGE_DEFAULT_MODEL || '';
// BRIDGE_PIN=1: send EVERY request to the chosen model. After a live provider switch Claude Code may still send the previous provider's model name for a while.
let PIN = process.env.BRIDGE_PIN === '1';
let MAXTOK_PARAM = process.env.BRIDGE_MAXTOK_PARAM || (UP.includes('api.openai.com') ? 'max_completion_tokens' : 'max_tokens');
const MAX_OUT = Number(process.env.BRIDGE_MAX_OUT || 32000);
let routeStamp = -1;
function loadRoute() {
  if (!ROUTE_FILE) return;
  let st; try { st = fs.statSync(ROUTE_FILE); } catch { st = null; }
  const stamp = st ? st.mtimeMs : 0; if (stamp === routeStamp) return; routeStamp = stamp;
  let r = {}; try { r = JSON.parse(fs.readFileSync(ROUTE_FILE, 'utf8')); } catch { /* no route yet: own login */ }
  KIND = r.kind || 'login'; NAME = r.name || ''; AUTH = r.auth || 'bearer'; SMALL = r.small || ''; FALLBACK_KEY = r.fallbackKey || '';
  UP = String(r.upstream || ANTHROPIC).replace(/\/+$/, ''); KEY = r.key || ''; DEFAULT_MODEL = String(r.model || '').replace(/\[1m\]$/, ''); PIN = KIND !== 'login';
  OAUTH = r.oauth || ''; EFFORTS = r.efforts || []; PRICE = r.price || null;
  MAXTOK_PARAM = UP.includes('api.openai.com') ? 'max_completion_tokens' : 'max_tokens';
}
// OpenAI-compatible services such as Gemini may reject these keys; OpenAI does not need them.
const STRIP = new Set(['$schema', 'additionalProperties', 'propertyNames', 'patternProperties', 'exclusiveMinimum', 'exclusiveMaximum', '$id', '$comment']);

if (ROUTE_FILE ? !SECRET : (!UP || !KEY || !TOKEN)) { console.error('BRIDGE_ROUTE + BRIDGE_SECRET, or BRIDGE_UPSTREAM + BRIDGE_KEY + BRIDGE_TOKEN, are required'); process.exit(2); }

const rid = (p) => p + crypto.randomBytes(12).toString('hex');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const scrub = (s) => [KEY, TOKEN, FALLBACK_KEY, SECRET].filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s ?? ''));

// Gemini (OpenAI-compatible endpoint) returns a "thought_signature" on a tool call and requires it back on the next request.
// Anthropic format has no place for it, so the signature is attached to the tool-call id and split off again on the way back.
// The signature is base64 and carries + / = characters, which Anthropic and Gemini reject in a tool id (^[a-zA-Z0-9_-]+$):
// it is stored URL-safe as '__tsig__v2_' + base64url(utf8(sig)). Ids from older versions (raw signature) are still read; '__tsig__x0_' marks one that `connect repair` neutralised.
const SIG = '__tsig__';
const V2 = 'v2_';
const withSig = (id, tc) => { const sig = tc?.extra_content?.google?.thought_signature; return sig ? id + SIG + V2 + Buffer.from(String(sig), 'utf8').toString('base64url') : id; };
const splitSig = (id) => {
  const s = String(id || ''); const i = s.indexOf(SIG); if (i < 0) return { id: s, sig: null };
  const rest = s.slice(i + SIG.length);
  if (rest.startsWith('x0_')) return { id: s.slice(0, i), sig: null }; // neutralised by `connect repair`: the old signature is gone
  return { id: s.slice(0, i), sig: rest.startsWith(V2) ? Buffer.from(rest.slice(V2.length), 'base64url').toString('utf8') : rest };
};

// ---------- Anthropic -> OpenAI ----------
function textOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

function convertMessages(system, messages) {
  const out = [];
  const sys = typeof system === 'string' ? system : Array.isArray(system) ? system.map((b) => b.text || '').join('\n\n') : '';
  if (sys) out.push({ role: 'system', content: sys });
  for (const m of messages || []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => {
        const { id, sig } = splitSig(b.id);
        const c = { id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } };
        if (sig) c.extra_content = { google: { thought_signature: sig } };
        return c;
      });
      if (!text && !calls.length) continue; // message that only has "thinking"
      const msg = { role: 'assistant', content: text || null };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
    } else {
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        out.push({ role: 'tool', tool_call_id: splitSig(b.tool_use_id).id, content: textOf(b.content) || (b.is_error ? 'error' : 'ok') });
      }
      const parts = [];
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ type: 'text', text: b.text });
        else if (b.type === 'image' && b.source?.type === 'base64') {
          parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
        }
      }
      if (parts.length) out.push({ role: 'user', content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
    }
  }
  return out;
}

function sanitize(s) {
  if (Array.isArray(s)) return s.map(sanitize);
  if (s && typeof s === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(s)) if (!STRIP.has(k)) o[k] = sanitize(v);
    return o;
  }
  return s;
}

function convertTools(tools) {
  const t = (tools || []).filter((x) => !x.type || x.type === 'custom'); // Anthropic server tools (web_search, advisor...) are dropped
  return t.map((x) => ({ type: 'function', function: { name: x.name, description: x.description || '', parameters: sanitize(x.input_schema || { type: 'object', properties: {} }) } }));
}

function convertToolChoice(tc) {
  if (!tc) return undefined;
  if (tc.type === 'auto') return 'auto';
  if (tc.type === 'any') return 'required';
  if (tc.type === 'none') return 'none';
  if (tc.type === 'tool') return { type: 'function', function: { name: tc.name } };
  return undefined;
}

// Claude Code's /effort travels as output_config.effort; the closest level the model knows (not above the asked one) is sent.
const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const NO_EFFORT = new Set();
function pickEffort(asked, model) {
  const want = LEVELS.indexOf(asked); if (want < 0 || NO_EFFORT.has(model)) return '';
  const have = LEVELS.filter((l) => EFFORTS.includes(l)); return have.filter((l) => LEVELS.indexOf(l) <= want).pop() || have[0] || '';
}

function buildRequest(body) {
  const model = DEFAULT_MODEL && (PIN || String(body.model || '').startsWith('claude-')) ? DEFAULT_MODEL : body.model || DEFAULT_MODEL;
  const req = { model, messages: convertMessages(body.system, body.messages), stream: !!body.stream };
  const tools = convertTools(body.tools);
  if (tools.length) { req.tools = tools; const tc = convertToolChoice(body.tool_choice); if (tc) req.tool_choice = tc; }
  if (body.max_tokens) req[MAXTOK_PARAM] = Math.min(Number(body.max_tokens), MAX_OUT);
  if (req.stream) req.stream_options = { include_usage: true };
  const effort = pickEffort(body.output_config?.effort, model); if (effort) req.reasoning_effort = effort;
  return req;
}

// ---------- OpenAI -> Anthropic ----------
// OpenAI counts cached tokens inside the input; Anthropic (and the meter) keep them apart.
function normUsage(u) {
  const total = u?.prompt_tokens ?? u?.input_tokens ?? 0; const cr = Math.min(total, (u?.prompt_tokens_details || u?.input_tokens_details)?.cached_tokens || 0);
  return { in: total - cr, cr, cw: 0, out: u?.completion_tokens ?? u?.output_tokens ?? 0 };
}
const anthUsage = (u) => ({ input_tokens: u.in, cache_read_input_tokens: u.cr, cache_creation_input_tokens: u.cw, output_tokens: u.out });
const LIMIT_CODES = /subscription_sharing\w*usage_limit_exceeded/;
// ChatGPT-plan refusals in one plain sentence; anything else keeps the provider's own words.
function plainError(code, text) {
  const t = `${code || ''} ${text || ''}`;
  if (LIMIT_CODES.test(t)) return `ChatGPT usage limit reached (your plan's, or the one set for this app). Manage usage: ${USAGE_URL} . To go back to Claude type /connect claude`;
  if (/subscription_sharing_user_not_eligible/.test(t)) return 'Your ChatGPT account or workspace does not allow plan usage in other apps. Use an OpenAI API key, or type /connect claude';
  if (/subscription_sharing_(usage|user)_unavailable/.test(t)) return 'ChatGPT could not check your plan right now. Try again in a moment.';
  return String(text || 'upstream error');
}
const STOP = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', content_filter: 'end_turn', function_call: 'tool_use' };
function parseArgs(a) { try { return a ? JSON.parse(a) : {}; } catch { return {}; } }

function convertResponse(j, model) {
  const ch = j.choices?.[0] || {};
  const m = ch.message || {};
  const content = [];
  if (m.content) content.push({ type: 'text', text: m.content });
  for (const tc of m.tool_calls || []) content.push({ type: 'tool_use', id: withSig(tc.id || rid('toolu_'), tc), name: tc.function?.name || '', input: parseArgs(tc.function?.arguments) });
  const hasTool = content.some((c) => c.type === 'tool_use');
  return {
    id: j.id || rid('msg_'), type: 'message', role: 'assistant', model: j.model || model, content: content.length ? content : [{ type: 'text', text: '' }],
    stop_reason: hasTool ? 'tool_use' : STOP[ch.finish_reason] || 'end_turn', stop_sequence: null,
    usage: anthUsage(normUsage(j.usage)),
  };
}

async function streamResponse(up, res, model, api = 'chat') {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('message_start', { type: 'message_start', message: { id: rid('msg_'), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  let idx = -1, open = null, finish = null, sawTool = false;
  let usage = { in: 0, cr: 0, cw: 0, out: 0 };
  const closeBlock = () => { if (open) { send('content_block_stop', { type: 'content_block_stop', index: idx }); open = null; } };
  const startBlock = (kind, block) => { closeBlock(); idx += 1; open = kind; send('content_block_start', { type: 'content_block_start', index: idx, content_block: block }); };

  // Responses API events: text deltas, a function call item followed by argument deltas, then the final usage.
  const handleResponses = (j) => {
    if (j.type === 'response.output_text.delta' && j.delta) {
      if (open !== 'text') startBlock('text', { type: 'text', text: '' });
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: j.delta } });
    } else if (j.type === 'response.output_item.added' && j.item?.type === 'function_call') {
      sawTool = true;
      startBlock('tool', { type: 'tool_use', id: j.item.call_id || rid('toolu_'), name: j.item.name || '', input: {} });
      if (j.item.arguments) send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: j.item.arguments } });
    } else if (j.type === 'response.function_call_arguments.delta' && j.delta && open === 'tool') {
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: j.delta } });
    } else if (j.type === 'response.completed' || j.type === 'response.incomplete') {
      if (j.response?.usage) usage = normUsage(j.response.usage);
      if (j.response?.incomplete_details?.reason === 'max_output_tokens') finish = 'length';
    } else if (j.type === 'response.failed' || j.type === 'error') {
      const er = j.response?.error || j.error || j; const msg = scrub(plainError(er.code, er.message)).slice(0, 300);
      if (open !== 'text') startBlock('text', { type: 'text', text: '' });
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: `[${msg}]` } });
    }
  };
  const handle = (j) => {
    if (api === 'responses') return handleResponses(j);
    if (j.usage) usage = normUsage(j.usage);
    const ch = j.choices?.[0];
    if (!ch) return;
    const d = ch.delta || {};
    if (d.content) {
      if (open !== 'text') startBlock('text', { type: 'text', text: '' });
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: d.content } });
    }
    for (const tc of d.tool_calls || []) {
      // The name arrives only in the first part of a new call (OpenAI) or the call arrives whole (Gemini).
      if (tc.function?.name || open !== 'tool') {
        sawTool = true;
        startBlock('tool', { type: 'tool_use', id: withSig(tc.id || rid('toolu_'), tc), name: tc.function?.name || '', input: {} });
      }
      const a = tc.function?.arguments;
      if (a) send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: typeof a === 'string' ? a : JSON.stringify(a) } });
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  };

  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of up.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { handle(JSON.parse(data)); } catch { /* incomplete line */ }
    }
  }
  if (idx < 0) startBlock('text', { type: 'text', text: '' });
  closeBlock();
  send('message_delta', { type: 'message_delta', delta: { stop_reason: sawTool ? 'tool_use' : STOP[finish] || 'end_turn', stop_sequence: null }, usage: anthUsage(usage) });
  send('message_stop', { type: 'message_stop' });
  res.end();
  return usage;
}

// ---------- OpenAI Responses API ----------
// Codex and the newer GPT models refuse tools on /chat/completions and answer "use /v1/responses".
// The bridge notices that answer, remembers the model and talks to /responses for it from then on.
const RESP_MODELS = new Set();
const wantsResponses = (status, text) => (status === 400 || status === 404) && /v1\/responses/.test(String(text));

function toResponses(oreq) {
  const input = []; const sys = [];
  for (const m of oreq.messages) {
    if (m.role === 'system') { sys.push(m.content); continue; }
    if (m.role === 'tool') { input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: m.content }); continue; }
    if (m.role === 'assistant') {
      if (m.content) input.push({ role: 'assistant', content: [{ type: 'output_text', text: m.content }] });
      for (const c of m.tool_calls || []) input.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments });
      continue;
    }
    const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    input.push({ role: 'user', content: parts.map((x) => (x.type === 'image_url' ? { type: 'input_image', image_url: x.image_url.url } : { type: 'input_text', text: x.text })) });
  }
  const r = { model: oreq.model, input, stream: oreq.stream, store: false };
  if (sys.length) r.instructions = sys.join('\n\n');
  if (oreq.tools) {
    r.tools = oreq.tools.map((t) => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false }));
    const tc = oreq.tool_choice; if (tc) r.tool_choice = typeof tc === 'string' ? tc : { type: 'function', name: tc.function.name };
  }
  if (oreq[MAXTOK_PARAM]) r.max_output_tokens = Math.max(16, oreq[MAXTOK_PARAM]);
  if (oreq.reasoning_effort) r.reasoning = { effort: oreq.reasoning_effort };
  return r;
}

// ChatGPT-plan requests must always stream: for a caller that wants one JSON answer the stream is read to its end.
async function collectResponse(up) {
  let buf = '', done = null, failed = null; const dec = new TextDecoder();
  for await (const c of up.body) {
    buf += dec.decode(c, { stream: true }); let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!l.startsWith('data:')) continue;
      let j; try { j = JSON.parse(l.slice(5)); } catch { continue; }
      if (j.type === 'response.completed' || j.type === 'response.incomplete') done = j.response; else if (j.type === 'response.failed' || j.type === 'error') failed = j.response?.error || j.error || j;
    }
  }
  if (!done) throw Object.assign(new Error(plainError(failed?.code, failed?.message || 'the answer ended early')), { status: LIMIT_CODES.test(failed?.code || '') ? 400 : 502 });
  return done;
}

function convertResponsesResult(j, model) {
  const content = [];
  for (const it of j.output || []) {
    if (it.type === 'message') { const t = (it.content || []).map((c) => c.text || c.refusal || '').join(''); if (t) content.push({ type: 'text', text: t }); }
    else if (it.type === 'function_call') content.push({ type: 'tool_use', id: it.call_id || rid('toolu_'), name: it.name || '', input: parseArgs(it.arguments) });
  }
  const hasTool = content.some((c) => c.type === 'tool_use');
  return {
    id: j.id || rid('msg_'), type: 'message', role: 'assistant', model: j.model || model, content: content.length ? content : [{ type: 'text', text: '' }],
    stop_reason: hasTool ? 'tool_use' : j.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens' : 'end_turn', stop_sequence: null,
    usage: anthUsage(normUsage(j.usage)),
  };
}

// ---------- Anthropic-format routes (own login, Anthropic key, DeepSeek-style services) ----------
const HOP = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'upgrade', 'te']);
const HOP_RES = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);
const PLAIN_BLOCKS = new Set(['text', 'image', 'tool_use', 'tool_result', 'document']);
const safeId = (id) => { const s = String(id || ''); return /^[a-zA-Z0-9_-]+$/.test(s) ? s : s.replace(/[^a-zA-Z0-9_-]/g, '_'); };
function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 64e6) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
// A conversation may hold turns written by another provider. Tool ids are made valid for every service;
// for a service that is not Anthropic itself the model is pinned and Anthropic-only parts are removed.
function adaptBody(j, foreign) {
  for (const m of j.messages || []) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) { if (b.type === 'tool_use' && b.id) b.id = safeId(b.id); if (b.type === 'tool_result' && b.tool_use_id) b.tool_use_id = safeId(b.tool_use_id); }
    if (foreign) { m.content = m.content.filter((b) => PLAIN_BLOCKS.has(b.type)).map(({ cache_control, citations, ...b }) => b); if (!m.content.length) m.content = [{ type: 'text', text: '.' }]; }
  }
  if (!foreign) return j;
  const small = /haiku/i.test(String(j.model || ''));
  j.model = (small && SMALL) || DEFAULT_MODEL || j.model;
  if (Array.isArray(j.tools)) { j.tools = j.tools.filter((t) => !t.type || t.type === 'custom').map(({ cache_control, defer_loading, ...t }) => t); if (!j.tools.length) { delete j.tools; delete j.tool_choice; } }
  if (Array.isArray(j.system)) j.system = j.system.map(({ cache_control, ...b }) => b);
  for (const k of ['context_management', 'output_config', 'container', 'mcp_servers', 'betas', 'service_tier', 'speed']) delete j[k];
  return j;
}
async function passthrough(req, res, pathAndQuery, kind, key = KEY) {
  const name = NAME, price = PRICE; // a switch may rewrite the route while this answer is still running
  const raw = await readRaw(req);
  const first = UP === ANTHROPIC; const foreign = kind !== 'login' && !first; // the own login always speaks to Anthropic itself
  const h = {}; for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) h[k] = v;
  if (kind !== 'login') {
    delete h.authorization; delete h['x-api-key'];
    if (AUTH === 'api_key' || first) h['x-api-key'] = key; else { h.authorization = `Bearer ${key}`; h['x-api-key'] = key; }
    const beta = String(h['anthropic-beta'] || '').split(',').map((x) => x.trim()).filter((x) => x && !/^oauth-/.test(x));
    if (foreign || !beta.length) delete h['anthropic-beta']; else h['anthropic-beta'] = beta.join(',');
  }
  const isMsg = req.method === 'POST' && /^\/v1\/messages(\/count_tokens)?(\?|$)/.test(pathAndQuery);
  let body = raw, model = '';
  if (isMsg) {
    let j; try { j = JSON.parse(raw.toString() || '{}'); } catch { return sendError(res, 400, 'request body is not JSON'); }
    if (foreign && /count_tokens/.test(pathAndQuery)) return sendJson(res, 200, { input_tokens: Math.ceil(raw.length / 4) });
    adaptBody(j, foreign); model = j.model || ''; body = Buffer.from(JSON.stringify(j));
  } else if (foreign) return req.method === 'HEAD' ? (res.writeHead(200), res.end()) : sendJson(res, 200, {});
  const send = () => pfetch(UP + pathAndQuery, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
  let up = await send(); let via = kind;
  // own login out of quota: the same request goes out once more with the stored Anthropic API key, when the user allowed that
  if (kind === 'login' && up.status === 429 && FALLBACK_KEY && isMsg) {
    delete h.authorization; h['x-api-key'] = FALLBACK_KEY;
    const beta = String(h['anthropic-beta'] || '').split(',').map((x) => x.trim()).filter((x) => x && !/^oauth-/.test(x)); if (beta.length) h['anthropic-beta'] = beta.join(','); else delete h['anthropic-beta'];
    up = await send(); via = 'login->key';
  }
  if (isMsg) log(req.method, pathAndQuery.split('?')[0], via, model, '->', up.status);
  const oh = {}; up.headers.forEach((v, k) => { if (!HOP_RES.has(k)) oh[k] = v; });
  res.writeHead(up.status, oh);
  const counts = USAGE_FILE && isMsg && up.ok && !/count_tokens/.test(pathAndQuery); const paid = kind !== 'login' || via === 'login->key';
  const t = counts && paid ? meter.tap(/json/.test(up.headers.get('content-type') || '')) : null;
  if (up.body) for await (const c of up.body) { t?.feed(c); res.write(c); }
  res.end();
  try { // counting must never break an answer
    if (t) meter.add(USAGE_FILE, { name, model, u: t.end(), price });
    else if (counts) { const lim = planLimits(up.headers); if (lim) meter.setLimits(USAGE_FILE, lim); }
  } catch (e) { log('usage not saved:', e.message); }
}
// Anthropic reports how much of a Claude plan is used in the answer's headers.
function planLimits(h) {
  const one = (w) => { const v = h.get(`anthropic-ratelimit-unified-${w}-utilization`); return v === null || v === '' || Number.isNaN(Number(v)) ? null : { used: Number(v), reset: Number(h.get(`anthropic-ratelimit-unified-${w}-reset`)) || 0 }; };
  const a = one('5h'), b = one('7d'); return a || b ? { h5: a, d7: b } : null;
}

// ---------- HTTP ----------
function sendJson(res, status, obj) { const s = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) }); res.end(s); }
function sendError(res, status, message) {
  const type = status === 401 || status === 403 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status === 400 || status === 422 ? 'invalid_request_error' : status === 404 ? 'not_found_error' : 'api_error';
  sendJson(res, status >= 400 ? status : 502, { type: 'error', error: { type, message: scrub(message).slice(0, 600) } });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 64e6) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const authed = (req) => req.headers['x-api-key'] === TOKEN || req.headers.authorization === `Bearer ${TOKEN}`;
const upHeaders = () => ({ 'content-type': 'application/json', authorization: `Bearer ${KEY}` });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true });
    if (ROUTE_FILE) {
      const pre = `/r/${SECRET}`;
      if (!url.pathname.startsWith(`${pre}/`)) return sendError(res, 401, 'wrong local address');
      url.pathname = url.pathname.slice(pre.length); loadRoute();
      if (KIND !== 'openai') return await passthrough(req, res, url.pathname + url.search, KIND);
      if (req.method === 'HEAD') { res.writeHead(200); return res.end(); }
    } else if (!authed(req)) return sendError(res, 401, 'wrong local token');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      const r = await pfetch(`${UP}/models`, { headers: upHeaders() });
      if (!r.ok) return sendError(res, r.status, await r.text());
      const j = await r.json();
      const list = (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
      return sendJson(res, 200, { data: list.map((id) => ({ type: 'model', id, display_name: id })), has_more: false });
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      const b = await readBody(req);
      return sendJson(res, 200, { input_tokens: Math.ceil(JSON.stringify(b).length / 4) });
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      const body = await readBody(req);
      const base = UP, name = NAME, price = PRICE, oauth = OAUTH, key = KEY; // the route may change while this request is running
      const oreq = buildRequest(body); const wantStream = oreq.stream; const dropped = new Set();
      let token = oauth ? await accessToken(CHATGPT_FILE) : key;
      const send = (api) => {
        const b = api === 'responses' ? toResponses(oreq) : oreq; if (oauth) b.stream = true; for (const k of dropped) delete b[k];
        return pfetch(`${base}/${api === 'responses' ? 'responses' : 'chat/completions'}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(b) });
      };
      let api = oauth || RESP_MODELS.has(oreq.model) ? 'responses' : 'chat'; let up, text = '', renewed = false;
      for (let tries = 0; tries < 6; tries++) { // each round repairs one known refusal; anything else is reported
        up = await send(api); if (up.ok) break; text = await up.text();
        if (api === 'chat' && wantsResponses(up.status, text)) { RESP_MODELS.add(oreq.model); api = 'responses'; continue; }
        if (up.status === 400 && oreq.reasoning_effort && /reasoning|effort/i.test(text)) { NO_EFFORT.add(oreq.model); delete oreq.reasoning_effort; continue; }
        if (oauth && up.status === 401 && !renewed) { renewed = true; token = await accessToken(CHATGPT_FILE, { rejected: token }); continue; }
        if (oauth && up.status === 400) { let e = {}; try { e = JSON.parse(text).error || {}; } catch { /* not JSON */ } const k = String(e.param || '').split(/[.[]/)[0]; if (k && !dropped.has(k) && !['model', 'input', 'tools', 'instructions', 'store', 'stream'].includes(k)) { dropped.add(k); continue; } }
        break;
      }
      log('POST /v1/messages', oreq.model, api, 'stream=' + wantStream, oreq.reasoning_effort ? `effort=${oreq.reasoning_effort}` : 'effort=-', '->', up.status);
      if (!up.ok) { let code = ''; try { code = JSON.parse(text).error?.code || ''; } catch { /* not JSON */ } const msg = oauth ? plainError(code, text) : text; return sendError(res, oauth && LIMIT_CODES.test(code) ? 400 : up.status /* a used-up plan is not worth retrying */, String(msg).split(token).join('***')); }
      let u;
      if (wantStream) u = await streamResponse(up, res, oreq.model, api);
      else { const j = oauth ? await collectResponse(up) : await up.json(); u = normUsage(j.usage); sendJson(res, 200, api === 'responses' ? convertResponsesResult(j, oreq.model) : convertResponse(j, oreq.model)); }
      try { meter.add(USAGE_FILE, { name, model: oreq.model, u, price: oauth ? null : price }); } catch (e) { log('usage not saved:', e.message); }
      return;
    }
    sendError(res, 404, `no such path: ${url.pathname}`);
  } catch (e) {
    if (!res.headersSent) sendError(res, e.status || 502, OAUTH ? e.message : `bridge error: ${e.message}`); else res.end();
  }
});
server.listen(PORT, '127.0.0.1', () => log(`codetor-bridge ready 127.0.0.1:${PORT} -> ${ROUTE_FILE ? 'router' : new URL(UP).host}`));

// The plugin was uninstalled or disabled: put Claude Code back to its plain setup (the cleanup also stops this process a little later).
const WATCH = process.env.BRIDGE_WATCH || '', CLEANUP = process.env.BRIDGE_CLEANUP || '';
if (WATCH && CLEANUP) {
  let gone = 0;
  const t = setInterval(() => {
    let there = true; try { there = fs.readFileSync(WATCH, 'utf8').includes('"connect@codetor"'); } catch { /* unreadable: decide nothing */ }
    try { if (JSON.parse(fs.readFileSync(process.env.BRIDGE_SETTINGS || '', 'utf8')).enabledPlugins?.['connect@codetor'] === false) there = false; } catch { /* same */ }
    gone = there ? 0 : gone + 1; if (gone < 2) return; // twice in a row: an update rewrites the file
    clearInterval(t); log('plugin removed or disabled: restoring plain Claude Code');
    const c = spawn(process.execPath, [CLEANUP, 'cleanup'], { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref();
  }, Number(process.env.BRIDGE_WATCH_MS || 5000));
}
