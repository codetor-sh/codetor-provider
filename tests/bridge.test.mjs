// codetor-bridge test: fake OpenAI-compatible upstream + the real bridge process. Run: node tests/bridge.test.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_KEY = 'REAL-UPSTREAM-KEY-999', LOCAL = 'local-token-abc';
let last = null, mode = 'text';

const upstream = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'models/gem-1' }, { id: 'plain-2' }] })); }
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); last = { body, auth: req.headers.authorization };
    if (mode === 'error') { res.statusCode = 401; return res.end(`bad key ${REAL_KEY}`); }
    if (!body.stream) {
      res.setHeader('content-type', 'application/json');
      if (mode === 'tool') return res.end(JSON.stringify({ id: 'x', choices: [{ finish_reason: 'stop', message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } }] } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
      return res.end(JSON.stringify({ id: 'x', choices: [{ finish_reason: 'stop', message: { content: 'Salam' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    }
    res.setHeader('content-type', 'text/event-stream');
    const w = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (mode === 'stream-text') { w({ choices: [{ delta: { content: 'Hel' } }] }); w({ choices: [{ delta: { content: 'lo' } }] }); w({ choices: [{ delta: {}, finish_reason: 'stop' }] }); w({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }); }
    if (mode === 'stream-tool') { // OpenAI style: name + split arguments; finish_reason "stop" (like Gemini)
      w({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9', function: { name: 'Bash', arguments: '' } }] } }] });
      w({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"cmd":' } }] } }] });
      w({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] } }] });
      w({ choices: [{ delta: {}, finish_reason: 'stop' }] });
    }
    if (mode === 'stream-sig-b64') { w({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_h', extra_content: { google: { thought_signature: 'ab+/cd==' } }, function: { name: 'Bash', arguments: '{"cmd":"ls"}' } }] } }] }); w({ choices: [{ delta: {}, finish_reason: 'stop' }] }); }
    if (mode === 'stream-sig') { w({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_g', extra_content: { google: { thought_signature: 'SIG123' } }, function: { name: 'Bash', arguments: '{"cmd":"ls"}' } }] } }] }); w({ choices: [{ delta: {}, finish_reason: 'stop' }] }); }
    res.write('data: [DONE]\n\n'); res.end();
  });
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upPort = upstream.address().port, PORT = 19000 + Math.floor(Math.random() * 500);

const bridge = spawn(process.execPath, [path.join(here, '..', 'bridge', 'codetor-bridge.mjs')], {
  env: { ...process.env, BRIDGE_PORT: String(PORT), BRIDGE_TOKEN: LOCAL, BRIDGE_UPSTREAM: `http://127.0.0.1:${upPort}/v1`, BRIDGE_KEY: REAL_KEY, BRIDGE_DEFAULT_MODEL: 'real-model' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = ''; bridge.stdout.on('data', (d) => (logs += d)); bridge.stderr.on('data', (d) => (logs += d));
for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }

const call = (body, token = LOCAL) => fetch(`http://127.0.0.1:${PORT}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': token }, body: JSON.stringify(body) });
const sse = async (r) => (await r.text()).split('\n\n').filter(Boolean).map((b) => { const m = b.match(/event: (.*)\ndata: (.*)/s); return { event: m[1], data: JSON.parse(m[2]) }; });
let n = 0; const ok = (name) => { n += 1; console.log('  ✓', name); };

try {
  // 1) text, system; the claude-* model is replaced; upstream is called with the real key
  mode = 'text';
  let j = await (await call({ model: 'claude-haiku-5-5', max_tokens: 100, system: [{ type: 'text', text: 'SYS' }], messages: [{ role: 'user', content: 'salam' }] })).json();
  assert.equal(j.content[0].text, 'Salam'); assert.equal(j.stop_reason, 'end_turn'); assert.equal(j.usage.input_tokens, 7);
  assert.equal(last.body.model, 'real-model'); assert.equal(last.body.messages[0].role, 'system'); assert.equal(last.auth, `Bearer ${REAL_KEY}`); assert.equal(last.body.max_tokens, 100);
  ok('text + system + model replacement + upstream key');

  // 2) tools: schema is cleaned, server tool dropped; tool_calls -> tool_use
  mode = 'tool';
  j = await (await call({ model: 'x', max_tokens: 10, messages: [{ role: 'user', content: 'oxu' }], tools: [{ name: 'Read', description: 'd', input_schema: { $schema: 'http://x', type: 'object', additionalProperties: false, properties: { path: { type: 'string' } } } }, { type: 'advisor_20260301', name: 'advisor' }] })).json();
  assert.equal(last.body.tools.length, 1); assert.equal(last.body.tools[0].function.parameters.$schema, undefined); assert.equal(last.body.tools[0].function.parameters.additionalProperties, undefined);
  assert.deepEqual(j.content[0], { type: 'tool_use', id: 'call_1', name: 'Read', input: { path: 'a.txt' } }); assert.equal(j.stop_reason, 'tool_use');
  ok('tools: schema cleaned, server tool dropped, tool_use + stop_reason');

  // 3) tool result round trip
  mode = 'text';
  await call({ model: 'x', max_tokens: 10, messages: [{ role: 'user', content: 'oxu' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'h' }, { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'FAYL' }] }, { type: 'text', text: 'davam' }] }] });
  const m = last.body.messages;
  assert.equal(m[1].tool_calls[0].function.arguments, '{"path":"a"}'); assert.equal(m[2].role, 'tool'); assert.equal(m[2].tool_call_id, 'toolu_1'); assert.equal(m[2].content, 'FAYL'); assert.equal(m[3].content, 'davam');
  ok('tool result: assistant tool_calls + tool message + follow-up text (thinking dropped)');

  // 4) streaming: text
  mode = 'stream-text';
  let ev = await sse(await call({ model: 'x', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'a' }] }));
  assert.deepEqual(ev.map((e) => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(ev.filter((e) => e.event === 'content_block_delta').map((e) => e.data.delta.text).join(''), 'Hello'); assert.equal(ev.at(-2).data.delta.stop_reason, 'end_turn'); assert.equal(ev.at(-2).data.usage.output_tokens, 2);
  assert.equal(last.body.stream_options.include_usage, true);
  ok('streaming: text events and usage');

  // 5) streaming: tool call (tool_use even when finish=stop)
  mode = 'stream-tool';
  ev = await sse(await call({ model: 'x', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'a' }], tools: [{ name: 'Bash', input_schema: { type: 'object' } }] }));
  const start = ev.find((e) => e.event === 'content_block_start'); assert.equal(start.data.content_block.type, 'tool_use'); assert.equal(start.data.content_block.name, 'Bash'); assert.equal(start.data.content_block.id, 'call_9');
  assert.deepEqual(JSON.parse(ev.filter((e) => e.data.delta?.type === 'input_json_delta').map((e) => e.data.delta.partial_json).join('')), { cmd: 'ls' }); assert.equal(ev.at(-2).data.delta.stop_reason, 'tool_use');
  ok('streaming: tool call assembled from chunks, stop_reason=tool_use');

  // 5b) Gemini thought_signature: attached to the id and returned as extra_content on the next request
  mode = 'stream-sig';
  ev = await sse(await call({ model: 'x', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'a' }], tools: [{ name: 'Bash', input_schema: { type: 'object' } }] }));
  const sigId = ev.find((e) => e.event === 'content_block_start').data.content_block.id; assert.equal(sigId, 'call_g__tsig__v2_U0lHMTIz'); // base64url of the signature: only [A-Za-z0-9_-]
  mode = 'text';
  await call({ model: 'x', max_tokens: 10, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: [{ type: 'tool_use', id: sigId, name: 'Bash', input: { cmd: 'ls' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: sigId, content: 'ok' }] }] });
  assert.equal(last.body.messages[1].tool_calls[0].id, 'call_g'); assert.equal(last.body.messages[1].tool_calls[0].extra_content.google.thought_signature, 'SIG123'); assert.equal(last.body.messages[2].tool_call_id, 'call_g');
  ok('Gemini thought_signature: attached to the id, sent back as extra_content, tool_call_id stays clean');

  // 5c) a signature with + / = characters must still give an id Anthropic accepts (^[a-zA-Z0-9_-]+$)
  mode = 'stream-sig-b64';
  ev = await sse(await call({ model: 'x', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'a' }], tools: [{ name: 'Bash', input_schema: { type: 'object' } }] }));
  const sigId2 = ev.find((e) => e.event === 'content_block_start').data.content_block.id;
  assert.match(sigId2, /^[a-zA-Z0-9_-]+$/); assert.ok(!sigId2.includes('+') && !sigId2.includes('/') && !sigId2.includes('='));
  mode = 'text';
  await call({ model: 'x', max_tokens: 10, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: [{ type: 'tool_use', id: sigId2, name: 'Bash', input: { cmd: 'ls' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: sigId2, content: 'ok' }] }] });
  assert.equal(last.body.messages[1].tool_calls[0].id, 'call_h'); assert.equal(last.body.messages[1].tool_calls[0].extra_content.google.thought_signature, 'ab+/cd=='); assert.equal(last.body.messages[2].tool_call_id, 'call_h');
  ok('a signature with + / = is stored URL-safe, the id passes the Anthropic pattern and still round-trips');

  // 6) authentication and errors; no key leaks
  assert.equal((await call({ model: 'x', messages: [] }, 'wrong')).status, 401); mode = 'error';
  const er = await call({ model: 'x', max_tokens: 1, messages: [{ role: 'user', content: 'a' }] }); const et = await er.text();
  assert.equal(er.status, 401); assert.ok(!et.includes(REAL_KEY), 'key present in the response'); assert.equal(JSON.parse(et).error.type, 'authentication_error');
  ok('wrong local token gives 401; upstream error in Anthropic format, key hidden');

  // 7) models + count_tokens + no key in the log
  const mj = await (await fetch(`http://127.0.0.1:${PORT}/v1/models`, { headers: { 'x-api-key': LOCAL } })).json();
  assert.deepEqual(mj.data.map((x) => x.id), ['gem-1', 'plain-2']);
  const ct = await (await fetch(`http://127.0.0.1:${PORT}/v1/messages/count_tokens`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': LOCAL }, body: '{"messages":[{"role":"user","content":"abcdefgh"}]}' })).json(); assert.ok(ct.input_tokens > 0);
  assert.ok(!logs.includes(REAL_KEY) && !logs.includes(LOCAL), 'key present in the log');
  ok('/v1/models ("models/" prefix removed), count_tokens, no key in the log');
  // 8) BRIDGE_PIN=1: any requested model name (also a leftover from a previous provider) goes to the chosen model
  const PORT2 = PORT + 1;
  const pinned = spawn(process.execPath, [path.join(here, '..', 'bridge', 'codetor-bridge.mjs')], { env: { ...process.env, BRIDGE_PORT: String(PORT2), BRIDGE_TOKEN: LOCAL, BRIDGE_UPSTREAM: `http://127.0.0.1:${upPort}/v1`, BRIDGE_KEY: REAL_KEY, BRIDGE_DEFAULT_MODEL: 'real-model', BRIDGE_PIN: '1' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT2}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
    mode = 'text';
    await fetch(`http://127.0.0.1:${PORT2}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': LOCAL }, body: JSON.stringify({ model: 'deepseek-flash[1m]', max_tokens: 10, messages: [{ role: 'user', content: 'a' }] }) });
    assert.equal(last.body.model, 'real-model');
  } finally { pinned.kill(); }
  ok('pin: a leftover model name from the previous provider is replaced by the chosen model');
  console.log(`OK: ${n} bridge checks passed`);
} catch (e) { console.error('ERROR:', e.message); console.error(logs.slice(-600)); process.exitCode = 1; }
finally { bridge.kill(); upstream.close(); }
