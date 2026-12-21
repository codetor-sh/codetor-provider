// codetor-bridge test: fake OpenAI-compatible upstream + the real bridge process. Run: node tests/bridge.test.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_KEY = 'REAL-UPSTREAM-KEY-999', LOCAL = 'local-token-abc';
let last = null, mode = 'text'; const paths = [];

const upstream = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'models/gem-1' }, { id: 'plain-2' }] })); }
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); last = { body, auth: req.headers.authorization, headers: req.headers, url: req.url };
    if (mode === 'limit' && !req.headers['x-api-key']) { res.statusCode = 429; return res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'limit' } })); }
    if (mode === 'error') { res.statusCode = 401; return res.end(`bad key ${REAL_KEY}`); }
    if (mode === 'responses') { // a model that refuses /chat/completions and wants /v1/responses
      paths.push(req.url);
      if (req.url === '/v1/chat/completions') { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: 'This model is not supported in the v1/chat/completions endpoint. Use the v1/responses endpoint instead.' } })); }
      if (!body.stream) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ id: 'resp_1', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }, { type: 'function_call', call_id: 'call_r1', name: 'Read', arguments: '{"path":"a.txt"}' }], usage: { input_tokens: 9, output_tokens: 4 } })); }
      res.setHeader('content-type', 'text/event-stream'); const e = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      e({ type: 'response.output_text.delta', delta: 'Do' }); e({ type: 'response.output_text.delta', delta: 'ne' });
      e({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'call_r2', name: 'Bash', arguments: '' } });
      e({ type: 'response.function_call_arguments.delta', delta: '{"cmd":' }); e({ type: 'response.function_call_arguments.delta', delta: '"ls"}' });
      e({ type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 6 } } }); return res.end();
    }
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
  // Responses API: the refusal on /chat/completions is followed once, then the model goes straight to /responses
  mode = 'responses';
  const hist = [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'call_old__tsig__x0_ab_cd', name: 'Read', input: { path: 'b' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_old__tsig__x0_ab_cd', content: 'data' }] }];
  j = await (await call({ model: 'codex-x', max_tokens: 100, system: 'SYS', tools: [{ name: 'Read', description: 'r', input_schema: { type: 'object', properties: {} } }], messages: hist })).json();
  assert.equal(j.content[0].text, 'Hi'); assert.deepEqual(j.content[1], { type: 'tool_use', id: 'call_r1', name: 'Read', input: { path: 'a.txt' } }); assert.equal(j.stop_reason, 'tool_use'); assert.equal(j.usage.input_tokens, 9);
  assert.deepEqual(paths, ['/v1/chat/completions', '/v1/responses']);
  assert.equal(last.body.instructions, 'SYS'); assert.equal(last.body.tools[0].name, 'Read'); assert.equal(last.body.max_output_tokens, 100);
  assert.deepEqual(last.body.input.map((x) => x.type || x.role), ['user', 'assistant', 'function_call', 'function_call_output']);
  assert.equal(last.body.input[2].call_id, 'call_old'); assert.equal(last.body.input[3].call_id, 'call_old'); // repaired id: signature part dropped
  const rev = await sse(await call({ model: 'codex-x', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'go' }] }));
  assert.equal(paths.length, 3); assert.equal(paths[2], '/v1/responses');
  assert.equal(rev.filter((x) => x.data.delta?.type === 'text_delta').map((x) => x.data.delta.text).join(''), 'Done');
  assert.equal(rev.find((x) => x.data.content_block?.type === 'tool_use').data.content_block.id, 'call_r2');
  assert.equal(rev.filter((x) => x.data.delta?.type === 'input_json_delta').map((x) => x.data.delta.partial_json).join(''), '{"cmd":"ls"}');
  const md = rev.find((x) => x.event === 'message_delta').data; assert.equal(md.delta.stop_reason, 'tool_use'); assert.equal(md.usage.output_tokens, 6);
  ok('Responses API: automatic switch for codex-style models, tools, streaming, repaired ids');

  // router mode: one local address, the route file decides where a request goes; a switch is only a rewrite of that file
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-test-')); const RF = path.join(dir, 'route.json'); const RP = PORT + 600; const up = `http://127.0.0.1:${upPort}`;
    const setRoute = (r) => { fs.writeFileSync(RF, JSON.stringify(r)); const t = new Date(Date.now() + (setRoute.n = (setRoute.n || 0) + 1) * 2000); fs.utimesSync(RF, t, t); };
    const router = spawn(process.execPath, [path.join(here, '..', 'bridge', 'codetor-bridge.mjs')], { env: { ...process.env, BRIDGE_PORT: String(RP), BRIDGE_ROUTE: RF, BRIDGE_SECRET: 'sec123' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let rlogs = ''; router.stdout.on('data', (d) => (rlogs += d)); router.stderr.on('data', (d) => (rlogs += d));
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${RP}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
    const rcall = (body, secret = 'sec123') => fetch(`http://127.0.0.1:${RP}/r/${secret}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer OAUTH-LOGIN-TOKEN', 'anthropic-beta': 'oauth-2025-04-20,other-beta' }, body: JSON.stringify(body) });
    const msgs = [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: 'call_1__tsig__ab+/c=', name: 'Read', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1__tsig__ab+/c=', content: 'x' }] }];
    try {
      mode = 'text';
      assert.equal((await rcall({ model: 'claude-x', messages: msgs }, 'wrong')).status, 401);
      // own login: credential and body go through as they are, only tool ids are made valid
      setRoute({ kind: 'login', upstream: up });
      assert.equal((await rcall({ model: 'claude-x', max_tokens: 5, messages: msgs })).status, 200);
      assert.equal(last.auth, 'Bearer OAUTH-LOGIN-TOKEN'); assert.equal(last.headers['anthropic-beta'], 'oauth-2025-04-20,other-beta'); assert.equal(last.url, '/v1/messages'); assert.equal(last.body.model, 'claude-x');
      assert.equal(last.body.messages[1].content[0].type, 'thinking'); assert.equal(last.body.messages[1].content[1].id, 'call_1__tsig__ab__c_'); assert.equal(last.body.messages[2].content[0].tool_use_id, 'call_1__tsig__ab__c_');
      // Anthropic-format service with a stored key: the login credential never leaves, model pinned, Anthropic-only parts removed
      setRoute({ kind: 'anthropic', upstream: up, key: REAL_KEY, model: 'ds-model', small: 'ds-small' });
      assert.equal((await rcall({ model: 'claude-x', max_tokens: 5, context_management: {}, tools: [{ type: 'advisor_20260301', name: 'advisor' }, { name: 'Read', input_schema: { type: 'object' }, cache_control: {} }], messages: msgs })).status, 200);
      assert.equal(last.auth, `Bearer ${REAL_KEY}`); assert.equal(last.headers['x-api-key'], REAL_KEY); assert.ok(!('anthropic-beta' in last.headers)); assert.ok(!JSON.stringify(last).includes('OAUTH-LOGIN-TOKEN'));
      assert.equal(last.body.model, 'ds-model'); assert.deepEqual(last.body.tools, [{ name: 'Read', input_schema: { type: 'object' } }]); assert.ok(!('context_management' in last.body)); assert.deepEqual(last.body.messages[1].content.map((b) => b.type), ['tool_use']);
      await rcall({ model: 'claude-haiku-9', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] }); assert.equal(last.body.model, 'ds-small');
      // OpenAI-format service through the same address
      setRoute({ kind: 'openai', upstream: `${up}/v1`, key: REAL_KEY, model: 'gpt-x' });
      const oj = await (await rcall({ model: 'claude-x', max_tokens: 5, messages: msgs })).json(); assert.equal(oj.content[0].text, 'Salam'); assert.equal(last.url, '/v1/chat/completions'); assert.equal(last.body.model, 'gpt-x'); assert.equal(last.auth, `Bearer ${REAL_KEY}`);
      // plan limit on the own login: retried once with the stored API key, only when the user switched that on
      mode = 'limit'; setRoute({ kind: 'login', upstream: up });
      assert.equal((await rcall({ model: 'claude-x', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] })).status, 429);
      setRoute({ kind: 'login', upstream: up, fallbackKey: 'sk-ant-FALLBACK' });
      assert.equal((await rcall({ model: 'claude-x', max_tokens: 5, messages: [{ role: 'user', content: 'x' }] })).status, 200); assert.equal(last.headers['x-api-key'], 'sk-ant-FALLBACK'); assert.equal(last.auth, undefined); assert.equal(last.headers['anthropic-beta'], 'other-beta');
      assert.ok(!rlogs.includes(REAL_KEY) && !rlogs.includes('OAUTH-LOGIN-TOKEN') && !rlogs.includes('sk-ant-FALLBACK') && !rlogs.includes('sec123'));
      ok('router: wrong address refused; own login passes through; key routes swap the credential; OpenAI route translates; opt-in fallback at the plan limit; no secret in the log');
    } finally { router.kill(); mode = 'text'; }
  }

  console.log(`OK: ${n} bridge checks passed`);
} catch (e) { console.error('ERROR:', e.message); console.error(logs.slice(-600)); process.exitCode = 1; }
finally { bridge.kill(); upstream.close(); }
