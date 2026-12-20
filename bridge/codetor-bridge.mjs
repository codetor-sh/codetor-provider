#!/usr/bin/env node
// codetor-bridge: Anthropic /v1/messages  <->  OpenAI-compatible /chat/completions translator (zero dependencies, Node 18+).
// Lets Claude Code work with OpenAI, Gemini (its OpenAI-compatible endpoint), OpenRouter, Groq and so on.
// Listens on 127.0.0.1 only. The key is read only from the environment; it is never written to logs or responses.
import { pfetch } from '../cli/net.mjs';
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.BRIDGE_PORT || 18741);
const TOKEN = process.env.BRIDGE_TOKEN || '';
const UP = (process.env.BRIDGE_UPSTREAM || '').replace(/\/+$/, '');
const KEY = process.env.BRIDGE_KEY || '';
const DEFAULT_MODEL = process.env.BRIDGE_DEFAULT_MODEL || '';
// BRIDGE_PIN=1: send EVERY request to the chosen model. After a live provider switch Claude Code may still send the previous provider's model name for a while.
const PIN = process.env.BRIDGE_PIN === '1';
const MAXTOK_PARAM = process.env.BRIDGE_MAXTOK_PARAM || (UP.includes('api.openai.com') ? 'max_completion_tokens' : 'max_tokens');
const MAX_OUT = Number(process.env.BRIDGE_MAX_OUT || 32000);
// OpenAI-compatible services such as Gemini may reject these keys; OpenAI does not need them.
const STRIP = new Set(['$schema', 'additionalProperties', 'propertyNames', 'patternProperties', 'exclusiveMinimum', 'exclusiveMaximum', '$id', '$comment']);

if (!UP || !KEY || !TOKEN) { console.error('BRIDGE_UPSTREAM, BRIDGE_KEY and BRIDGE_TOKEN are required'); process.exit(2); }

const rid = (p) => p + crypto.randomBytes(12).toString('hex');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const scrub = (s) => String(s ?? '').split(KEY).join('***').split(TOKEN).join('***');

// Gemini (OpenAI-compatible endpoint) returns a "thought_signature" on a tool call and requires it back on the next request.
// Anthropic format has no place for it, so the signature is attached to the tool-call id and split off again on the way back.
// The signature is base64 and carries + / = characters, which Anthropic and Gemini reject in a tool id (^[a-zA-Z0-9_-]+$):
// it is stored URL-safe as '__tsig__v2_' + base64url(utf8(sig)). Ids from older versions (raw signature) are still read.
const SIG = '__tsig__';
const V2 = 'v2_';
const withSig = (id, tc) => { const sig = tc?.extra_content?.google?.thought_signature; return sig ? id + SIG + V2 + Buffer.from(String(sig), 'utf8').toString('base64url') : id; };
const splitSig = (id) => {
  const s = String(id || ''); const i = s.indexOf(SIG); if (i < 0) return { id: s, sig: null };
  const rest = s.slice(i + SIG.length);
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

function buildRequest(body) {
  const model = DEFAULT_MODEL && (PIN || String(body.model || '').startsWith('claude-')) ? DEFAULT_MODEL : body.model || DEFAULT_MODEL;
  const req = { model, messages: convertMessages(body.system, body.messages), stream: !!body.stream };
  const tools = convertTools(body.tools);
  if (tools.length) { req.tools = tools; const tc = convertToolChoice(body.tool_choice); if (tc) req.tool_choice = tc; }
  if (body.max_tokens) req[MAXTOK_PARAM] = Math.min(Number(body.max_tokens), MAX_OUT);
  if (req.stream) req.stream_options = { include_usage: true };
  return req;
}

// ---------- OpenAI -> Anthropic ----------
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
    usage: { input_tokens: j.usage?.prompt_tokens || 0, output_tokens: j.usage?.completion_tokens || 0 },
  };
}

async function streamResponse(up, res, model) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('message_start', { type: 'message_start', message: { id: rid('msg_'), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  let idx = -1, open = null, finish = null, sawTool = false;
  const usage = { in: 0, out: 0 };
  const closeBlock = () => { if (open) { send('content_block_stop', { type: 'content_block_stop', index: idx }); open = null; } };
  const startBlock = (kind, block) => { closeBlock(); idx += 1; open = kind; send('content_block_start', { type: 'content_block_start', index: idx, content_block: block }); };

  const handle = (j) => {
    if (j.usage) { usage.in = j.usage.prompt_tokens || usage.in; usage.out = j.usage.completion_tokens || usage.out; }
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
  send('message_delta', { type: 'message_delta', delta: { stop_reason: sawTool ? 'tool_use' : STOP[finish] || 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.out } });
  send('message_stop', { type: 'message_stop' });
  res.end();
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
    if (!authed(req)) return sendError(res, 401, 'wrong local token');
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
      const oreq = buildRequest(body);
      const up = await pfetch(`${UP}/chat/completions`, { method: 'POST', headers: upHeaders(), body: JSON.stringify(oreq) });
      log('POST /v1/messages', oreq.model, 'stream=' + oreq.stream, '->', up.status);
      if (!up.ok) return sendError(res, up.status, await up.text());
      if (oreq.stream) return await streamResponse(up, res, oreq.model);
      return sendJson(res, 200, convertResponse(await up.json(), oreq.model));
    }
    sendError(res, 404, `no such path: ${url.pathname}`);
  } catch (e) {
    if (!res.headersSent) sendError(res, 502, `bridge error: ${e.message}`); else res.end();
  }
});
server.listen(PORT, '127.0.0.1', () => log(`codetor-bridge ready 127.0.0.1:${PORT} -> ${new URL(UP).host}`));
