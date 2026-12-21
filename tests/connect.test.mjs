// connect CLI test (Node, platform independent): fake Anthropic/OpenAI server + real CLI processes. Run: node tests/connect.test.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli', 'connect.mjs');
const KEY = 'SECRET-KEY-123', MOCK_PORT = 18999, BR_PORT = 18997;
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-test-'));
const CFG = path.join(T, 'cfg'); fs.mkdirSync(CFG);
const SETTINGS = path.join(CFG, 'settings.json');
fs.writeFileSync(SETTINGS, JSON.stringify({ theme: 'dark', env: { FOO: '1', ANTHROPIC_MODEL: 'old-model' } }));
const presets = path.join(T, 'presets.json');
fs.writeFileSync(presets, JSON.stringify({ providers: [
  { name: 'MockAnthropic', base_url: `http://127.0.0.1:${MOCK_PORT}`, auth: 'api_key', model: 'alpha', tier: 'paid', status: 'x' },
  { name: 'MockBearer', base_url: `http://127.0.0.1:${MOCK_PORT}`, model: 'beta-free', tier: 'paid+free', status: 'x', env: { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1', EXTRA_ONE: 'e1' } },
  { name: 'MockBridged', base_url: '', bridge: { upstream: `http://127.0.0.1:${MOCK_PORT}/v1`, port: BR_PORT }, model: 'mock-model', tier: 'paid', status: 'x', env: { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' } },
] }));

let mockVersion = '99.0.0';
const mock = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const okKey = req.headers['x-api-key'] === KEY || req.headers.authorization === `Bearer ${KEY}`;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/plugin.json') return send(200, { version: mockVersion });
    if (!okKey) return send(401, { error: 'bad key' });
    if (req.url.startsWith('/v1/models')) return send(200, { data: [{ id: 'alpha' }, { id: 'beta-free' }] });
    if (req.url === '/v1/messages') return send(200, { type: 'message' });
    if (req.url === '/v1/chat/completions') return send(200, { id: 'x', choices: [{ finish_reason: 'stop', message: { content: 'pong' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    send(404, {});
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

const catalog = path.join(T, 'catalog.json');
fs.writeFileSync(catalog, JSON.stringify({
  mockcat: { id: 'mockcat', name: 'Mock Cat', env: ['MOCKCAT_KEY'], npm: '@ai-sdk/openai-compatible', api: `http://127.0.0.1:${MOCK_PORT}/v1`, models: {
    'a-free': { id: 'a-free', name: 'A Free', tool_call: true, cost: { input: 0, output: 0 }, limit: { context: 128000 } },
    'b-paid': { id: 'b-paid', name: 'B Paid', tool_call: true, cost: { input: 1, output: 2 } },
    'c-notools': { id: 'c-notools', name: 'C No Tools', tool_call: false, cost: { input: 1, output: 2 } },
    'd-old': { id: 'd-old', name: 'D Old', tool_call: true, status: 'deprecated', cost: { input: 1, output: 2 } },
    'gpt-5-x': { id: 'gpt-5-x', name: 'GPT Five X', tool_call: true, cost: { input: 3, output: 4 } } } },
  'github-copilot': { id: 'github-copilot', name: 'Copilot', env: [], api: 'https://example.invalid', models: {} },
  noapi: { id: 'noapi', name: 'No Api Provider', env: [], npm: '@ai-sdk/unknown', models: {} },
}));
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_OAUTH_TOKEN']) delete process.env[k];
const env = { ...process.env, CONNECT_SETTLE_MS: '0', CONNECT_CATALOG: catalog, CLAUDE_CONFIG_DIR: CFG, CONNECT_PRESETS: presets, CONNECT_NO_BROWSER: '1', CONNECT_NO_FETCH: '1', CONNECT_ROUTER_PORT: String(BR_PORT), CONNECT_REAP_MS: '150' };
for (const k of Object.keys(env)) if (k.startsWith('ANTHROPIC')) delete env[k];
// spawnSync would block the fake server (same process), so run asynchronously
const readJsonT = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const run = (args, input, extra = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [CLI, ...args], { env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
  c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
  const t = setTimeout(() => c.kill(), 60000); c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  c.stdin.end(input ?? '');
});
const settings = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const dataFile = (f) => path.join(CFG, 'connect', f);
let n = 0; const ok = (m) => { n += 1; console.log('  ✓', m); };
const route = () => readJsonT(dataFile('route.json'));
const ROUTER_URL = /^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]{32}$/;
const bridgeUp = async () => { try { return (await fetch(`http://127.0.0.1:${readJsonT(dataFile('bridge.json')).port}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };

try {
  let r = await run(['list']); assert.match(r.stdout, /1\) MockAnthropic/); assert.match(r.stdout, /bridge → 127\.0\.0\.1:18999/); assert.ok(!r.stdout.includes('key saved')); ok('list: providers and bridge marker');

  r = await run(['use', 'mockbearer']); assert.equal(r.status, 1); assert.match(r.stderr, /NO_KEY/); ok('use without a key is rejected');

  r = await run(['key', 'MockBearer'], KEY); assert.equal(r.status, 0, r.stderr); // pipe without a trailing newline
  r = await run(['key', 'MockAnthropic'], KEY + '\n'); assert.equal(r.status, 0);
  r = await run(['key', 'MockBridged'], KEY); assert.equal(r.status, 0);
  r = await run(['keys']); assert.match(r.stdout, /MockBearer: key SAVED/); assert.ok(!r.stdout.includes(KEY));
  if (process.platform !== 'win32') assert.equal((fs.statSync(dataFile('keys.json')).mode & 0o777).toString(8), '600');
  ok('key: via pipe (also without newline), keys shows no values, keys.json is 600');

  r = await run(['models', 'mockbearer']); assert.ok(r.stdout.indexOf('beta-free  [FREE]') >= 0 && r.stdout.indexOf('beta-free  [FREE]') < r.stdout.indexOf('alpha')); ok('models: FREE first');

  r = await run(['use', 'mockbearer']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.match(r.stdout, /^OK/); assert.ok(!r.stdout.includes(KEY));
  let e = settings().env; assert.match(e.ANTHROPIC_BASE_URL, ROUTER_URL); assert.ok(!('ANTHROPIC_API_KEY' in e)); assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'connect-plugin-no-claude-login'); assert.equal(e.ANTHROPIC_MODEL, 'old-model'); assert.equal(e.FOO, '1'); assert.equal(settings().theme, 'dark');
  assert.ok(!fs.readFileSync(SETTINGS, 'utf8').includes(KEY)); assert.deepEqual({ kind: route().kind, model: route().model, upstream: route().upstream }, { kind: 'anthropic', model: 'beta-free', upstream: `http://127.0.0.1:${MOCK_PORT}` });
  if (process.platform !== 'win32') assert.equal((fs.statSync(dataFile('route.json')).mode & 0o777).toString(8), '600');
  assert.ok(fs.existsSync(path.join(CFG, 'settings.json.connect.bak'))); ok('use: Claude Code gets only the router address (no key, no token), the route file holds the target, backup taken');

  fs.writeFileSync(path.join(CFG, '.claude.json'), JSON.stringify({ oauthAccount: { a: 1 } })); await run(['use', 'mockbearer']); assert.ok(!settings().env.ANTHROPIC_AUTH_TOKEN);
  ok('stand-in token only while there is no Claude sign-in');

  { const before = fs.readFileSync(SETTINGS, 'utf8'); const pid = readJsonT(dataFile('bridge.json')).pid;
    r = await run(['use', 'mockanthropic']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.equal(route().auth, 'api_key'); assert.equal(route().name, 'MockAnthropic');
    r = await run(['use', 'claude']); assert.match(r.stdout, /^OK: Claude \(your own login\)/); assert.equal(route().kind, 'login');
    r = await run(['use', 'mockanthropic']); assert.equal(r.status, 0);
    assert.equal(fs.readFileSync(SETTINGS, 'utf8'), before); assert.equal(readJsonT(dataFile('bridge.json')).pid, pid);
    ok('switching provider (and to the own login and back) changes only the route: settings.json and the router stay exactly the same'); }

  r = await run(['status']); assert.match(r.stdout, /Active: MockAnthropic/); assert.ok(!r.stdout.includes(KEY)); ok('status does not show the key');

  r = await run(['off']); e = settings().env; assert.match(r.stdout, /Restored/); assert.equal(e.ANTHROPIC_MODEL, 'old-model'); assert.equal(e.FOO, '1'); assert.ok(!('ANTHROPIC_API_KEY' in e), 'a key in the shell must not be hidden'); assert.equal(e.ANTHROPIC_BASE_URL, ''); ok('off: original settings (old-model) restored; cleared values are written empty so open windows let go of them');
  await run(['startup']); e = settings().env; assert.ok(!('ANTHROPIC_BASE_URL' in e) && !('ANTHROPIC_API_KEY' in e) && !('EXTRA_ONE' in e)); assert.equal(e.FOO, '1'); assert.equal(e.ANTHROPIC_MODEL, 'old-model');
  await run(['off']); e = settings().env; assert.equal(e.ANTHROPIC_BASE_URL, ''); assert.equal(e.ANTHROPIC_MODEL, 'old-model'); ok('next launch removes the empty entries; off without a provider still releases open windows');

  fs.writeFileSync(dataFile('keys.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')), MockBearer: 'WRONG' }));
  const before = fs.readFileSync(SETTINGS, 'utf8'); r = await run(['use', 'mockbearer']); assert.equal(r.status, 1); assert.match(r.stderr, /Nothing was changed/); assert.equal(fs.readFileSync(SETTINGS, 'utf8'), before); assert.ok(!fs.existsSync(dataFile('route.json')) && !fs.existsSync(dataFile('bridge.json'))); ok('wrong key: check fails, settings unchanged, no router left behind');
  r = await run(['key', 'MockBearer'], KEY);

  // "Claude" = own account: no key needed (even if the stored Anthropic API key is wrong); requests pass through with the user's own login
  r = await run(['use', 'claude']); assert.equal(r.status, 0); assert.match(r.stdout, /^OK: Claude \(your own login\)/); assert.ok(!/NO_KEY|401|Check failed/.test(r.stdout + r.stderr)); assert.equal(route().kind, 'login'); assert.ok(!route().fallbackKey);
  r = await run(['fallback', 'on']); assert.equal(r.status, 1); assert.match(r.stderr, /NO_KEY/);
  await run(['key', 'Anthropic (your own API key)'], 'sk-ant-FALLBACK-KEY-123456'); r = await run(['fallback', 'on']); assert.match(r.stdout, /ON/); assert.equal(route().fallbackKey, 'sk-ant-FALLBACK-KEY-123456'); assert.ok(!r.stdout.includes('FALLBACK-KEY'));
  r = await run(['fallback', 'off']); assert.ok(!route().fallbackKey); await run(['forget', 'Anthropic (your own API key)']); await run(['off']);
  ok('use claude: no key, own login through the router; fallback to the API key at the plan limit is opt-in');
  r = await run(['list']); assert.match(r.stdout, /^0\) Claude \(your own account/m); ok('list: 0) Claude (your own account) first');
  // forget: reset a key
  await run(['key', 'MockApi'], KEY).catch(() => {}); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /Deleted the MockBearer key/); assert.ok(!('MockBearer' in readJsonT(dataFile('keys.json')))); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /No stored key/);
  await run(['key', 'MockBearer'], KEY); r = await run(['use', 'MockBearer']); assert.equal(r.status, 0, r.stderr + r.stdout); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /active provider/); assert.match((await run(['status'])).stdout, /plain Claude Code/);
  await run(['key', 'MockBearer'], KEY); ok('forget: key deleted, a repeat says none stored, back to own account if it was active');
  r = await run(['list', 'free']); assert.ok(!/^0\)/m.test(r.stdout)); ok('list free: filter works');
  // catalogue (models.dev format): derived providers, search, models, env key, recent
  r = await run(['list']); assert.match(r.stdout, /Other: 1 more providers/); assert.ok(!/Copilot|No Api Provider/.test(r.stdout)); r = await run(['list', 'all']); assert.match(r.stdout, /Mock Cat/); ok('catalogue: unsupported providers hidden, others listed');
  r = await run(['search', 'mock c']); assert.match(r.stdout, /Mock Cat/); r = await run(['search', 'zzzz']); assert.match(r.stdout, /No provider matches/); ok('search: finds by name, says so when nothing matches');
  r = await run(['models', 'mockcat']); const ml = r.stdout.split('\n'); assert.match(ml[0], /RECOMMENDED: gpt-5-x/); assert.match(ml[1], /^a-free  A Free  \[FREE\]  128k ctx/); assert.ok(!r.stdout.includes('d-old') && !/^c-notools/m.test(r.stdout)); assert.match(r.stdout, /1 model\(s\) without tool calling/); ok('models: free first, deprecated and no-tool models hidden, default by priority, works without a key');
  r = await run(['models', 'mockcat', '--all']); assert.match(r.stdout, /c-notools/); r = await run(['models', 'mockcat', 'paid']); assert.ok(!r.stdout.includes('a-free  A Free')); ok('models: --all and text filter');
  r = await run(['keys'], '', { MOCKCAT_KEY: KEY }); assert.match(r.stdout, /Mock Cat: key from environment variable \$MOCKCAT_KEY/); assert.ok(!r.stdout.includes(KEY));
  r = await run(['use', 'mockcat'], '', { MOCKCAT_KEY: KEY }); assert.equal(r.status, 0, r.stderr + r.stdout); assert.match(r.stdout, /^OK: Mock Cat \(model: gpt-5-x\)/); assert.ok(!fs.readFileSync(SETTINGS, 'utf8').includes(KEY)); ok('use: key from the provider env var, default model picked, no key written to settings');
  r = await run(['recent']); assert.match(r.stdout, /Mock Cat \| gpt-5-x/); await run(['off']); ok('recent: last used model is remembered');
  // data for the in-terminal dialog (hooks/connect-ui.tsx)
  { r = await run(['json', 'providers']); assert.equal(r.status, 0, r.stderr); const j = JSON.parse(r.stdout); assert.ok(j.providers.some((x) => x.name === 'Mock Cat' && x.free !== undefined && 'hasKey' in x));
    r = await run(['json', 'models', 'mockcat']); const m = JSON.parse(r.stdout); assert.equal(m.provider, 'Mock Cat'); assert.ok(m.rows.length > 0 && 'free' in m.rows[0]); assert.ok(!r.stdout.includes(KEY));
    ok('json providers / json models for the dialog (no key in the output)'); }
  { const { deriveProviders } = await import('../cli/catalog.mjs'); const l = deriveProviders({ deepseek: { name: 'DeepSeek', api: 'https://api.deepseek.com', models: {} } }, [{ id: 'deepseek', name: 'DeepSeek', base_url: 'https://api.deepseek.com/anthropic' }]); assert.ok(!l[0].bridge); ok('a provider with its own Anthropic endpoint gets no bridge'); }
  // proxy: provider calls go through it, this computer never does
  { const seen = []; const px = http.createServer((q, s) => { seen.push(q.url); s.end(JSON.stringify({ via: 'proxy', b: q.headers['proxy-authorization'] || '' })); }); await new Promise((ok2) => px.listen(0, '127.0.0.1', ok2));
    const P = `http://u:p@127.0.0.1:${px.address().port}`; process.env.HTTP_PROXY = P; const { pfetch, proxyFor, localNoProxy } = await import('../cli/net.mjs');
    const j = await (await pfetch('http://provider.example/v1/x', { method: 'POST', body: '{}' })).json(); assert.equal(j.via, 'proxy'); assert.match(j.b, /^Basic /); assert.deepEqual(seen, ['http://provider.example/v1/x']); assert.equal(proxyFor('http://127.0.0.1:1/'), null);
    process.env.NO_PROXY = 'corp.local'; assert.equal(proxyFor('http://a.corp.local/'), null); assert.equal(localNoProxy(), 'corp.local,127.0.0.1,localhost'); delete process.env.NO_PROXY; delete process.env.HTTP_PROXY; px.close();
    r = await run(['use', 'mockbearer'], '', { HTTP_PROXY: 'http://127.0.0.1:9' }); assert.equal(r.status, 0, r.stderr); assert.match(settings().env.NO_PROXY, /127\.0\.0\.1/); await run(['off']); assert.equal(settings().env.NO_PROXY, ''); ok('proxy: used for providers, never for this computer; NO_PROXY is set for Claude Code'); }
  // the shipped providers.json must be valid and complete
  const shipped = JSON.parse(fs.readFileSync(path.join(path.dirname(CLI), '..', 'providers.json'), 'utf8')).providers;
  assert.ok(shipped.length >= 11 && shipped.some((x) => /free/i.test(x.tier)) && shipped.every((x) => x.name && x.status && (x.base_url || x.bridge || x.auth === 'api_key'))); ok('providers.json is valid JSON with complete entries');
  // hook: /connect-key intercepts the key before the model and blocks
  const hook = (prompt) => run(['hook-key'], JSON.stringify({ prompt }));
  r = await hook('salam, adi mesaj'); assert.equal(r.stdout.trim(), ''); ok('hook: ordinary prompts are left alone');
  r = await hook('/connect-key mockbearer  "Bearer sk-test-KEY1234567890abcd"  '); let hj = JSON.parse(r.stdout); assert.equal(hj.decision, 'block'); assert.ok(!r.stdout.includes('KEY1234567890abcd')); assert.match(hj.reason, /Key for MockBearer saved \(sk-test…abcd, 25 chars\)/);
  assert.equal(JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')).MockBearer, 'sk-test-KEY1234567890abcd'); ok('hook: key stored (Bearer/quotes cleaned), blocked, no key in the reply, fingerprint shown');
  // pending + model: the switch happens as soon as the key is saved
  await run(['pending', 'MockBearer', 'beta-free']); await run(['off']); fs.writeFileSync(dataFile('keys.json'), '{}');
  r = await hook('/connect-key sk-wrong-KEY-0000000000abcdef'); assert.match(JSON.parse(r.stdout).reason, /Check failed[\s\S]*type it again/); await run(['pending', 'MockBearer', 'beta-free']);
  r = await hook('/connect-key ' + KEY); hj = JSON.parse(r.stdout); assert.match(hj.reason, /MockBearer: key saved/); assert.match(hj.reason, /OK:/); assert.ok(!r.stdout.includes('KEY1234567890abcd'));
  assert.equal(route().model, 'beta-free'); ok('hook: with pending, the key is stored AND the switch happens automatically');
  await run(['pending', 'MockBearer', 'beta-free']); await run(['off']); fs.writeFileSync(dataFile('keys.json'), '{}');
  await run(['pending', 'NewProv']); r = await hook('/connect-key PENDING-KEY-ABCDEFGHIJK-1234'); assert.equal(JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')).NewProv, 'PENDING-KEY-ABCDEFGHIJK-1234'); ok('hook: pending key is stored for the pending provider');
  r = await hook('/connect-key zzzkey-LONGER-than12'); assert.match(JSON.parse(r.stdout).reason, /not known which provider/); assert.ok(readJsonT(dataFile('scrub.json')).some((e) => e.k === 'zzzkey-LONGER-than12')); r = await hook('/connect-key'); assert.match(JSON.parse(r.stdout).reason, /No key given/); ok('hook: clear error when provider or key is missing');
  // bare key right after a pending switch is intercepted; without pending it is left alone
  r = await hook('sk-ant-usr-AAAAAAAAAAAAAAAAAAAAAAAAAAAA'); assert.equal(r.stdout.trim(), ''); ok('hook: a bare key-like message is NOT touched when nothing is pending');
  await run(['off']); await run(['pending', 'MockBearer', 'beta-free']); r = await hook(KEY + KEY); hj = JSON.parse(r.stdout); assert.equal(hj.decision, 'block'); assert.ok(!r.stdout.includes(KEY)); assert.match(hj.reason, /MockBearer: key saved/);
  await run(['pending', 'MockBearer', 'beta-free']); r = await hook('hello how are you today my friend'); assert.equal(r.stdout.trim(), ''); await run(['key', 'MockBearer'], KEY); await run(['off']);
  ok('hook: with a pending switch, a bare key pasted as the next message is stored and blocked; ordinary text is left alone');
  await run(['key', 'MockBearer'], KEY); await run(['key', 'MockBridged'], KEY); await run(['key', 'MockApiKey'], KEY);
  // scrub: overwrite the key in logs with same-length filler
  const proj = path.join(CFG, 'projects', 'p'); fs.mkdirSync(proj, { recursive: true });
  const line = JSON.stringify({ type: 'queue-operation', content: '/connect-key ' + KEY }) + '\nanother line\n'; fs.writeFileSync(path.join(proj, 's.jsonl'), line); fs.writeFileSync(path.join(CFG, 'history.jsonl'), line);
  r = await run(['scrub']); assert.match(r.stdout, /Scrubbed: 2/); for (const f of [path.join(proj, 's.jsonl'), path.join(CFG, 'history.jsonl')]) { const c = fs.readFileSync(f, 'utf8'); assert.ok(!c.includes(KEY)); assert.equal(c.length, line.length); assert.ok(c.includes('another line')); }
  ok('scrub: key removed from logs and history, length and other content kept');

  // a foreign bridge already on the port must not be reused (its token is not ours)
  await run(['off']); await new Promise((res) => setTimeout(res, 900));
  { const ghost = http.createServer((q, s2) => { s2.writeHead(200, { 'content-type': 'application/json' }); s2.end('{"ok":true}'); }); await new Promise((res) => ghost.listen(BR_PORT, '127.0.0.1', res));
    r = await run(['use', 'mockbridged']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.ok(!settings().env.ANTHROPIC_BASE_URL.startsWith(`http://127.0.0.1:${BR_PORT}/`)); assert.match(settings().env.ANTHROPIC_BASE_URL, ROUTER_URL);
    await run(['off'], '', { CONNECT_REAP_MS: '1' }); await new Promise((res) => ghost.close(res)); await new Promise((res) => setTimeout(res, 700)); ok('bridge: a port already answering is never reused, the next free port is taken'); }
  // bridge
  r = await run(['use', 'mockbridged']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.ok(await bridgeUp());
  e = settings().env; assert.ok(e.ANTHROPIC_BASE_URL.startsWith(`http://127.0.0.1:${BR_PORT}/r/`)); assert.equal(route().kind, 'openai'); assert.ok(!fs.readFileSync(SETTINGS, 'utf8').includes(KEY)); ok('bridge: starts, no real key in settings');
  r = await run(['status']); assert.match(r.stdout, /router : running/); assert.ok(!r.stdout.includes(KEY));
  { const before = fs.readFileSync(SETTINGS, 'utf8'); const keep = fs.readFileSync(dataFile('keys.json'), 'utf8'); const k2 = JSON.parse(keep); k2.MockBearer = 'WRONG'; fs.writeFileSync(dataFile('keys.json'), JSON.stringify(k2));
    r = await run(['use', 'mockbearer']); assert.equal(r.status, 1); assert.ok(await bridgeUp()); assert.equal(fs.readFileSync(SETTINGS, 'utf8'), before); assert.equal(route().name, 'MockBridged'); fs.writeFileSync(dataFile('keys.json'), keep); ok('a failed switch leaves the working route, router and settings alone'); }
  process.kill(JSON.parse(fs.readFileSync(dataFile('bridge.json'), 'utf8')).pid); await new Promise((r2) => setTimeout(r2, 600)); assert.ok(!(await bridgeUp())); r = await hook('hello'); assert.equal(r.stdout.trim(), ''); assert.ok(await bridgeUp()); ok('a dead bridge is restarted by the next message');
  process.kill(JSON.parse(fs.readFileSync(dataFile('bridge.json'), 'utf8')).pid); await new Promise((r2) => setTimeout(r2, 600));
  assert.match((await run(['status'])).stdout, /STOPPED/); r = await run(['ensure']); assert.match(r.stdout, /restored/); assert.ok(await bridgeUp()); ok('when the bridge stops, status says so and ensure restores it');
  { const port = readJsonT(dataFile('bridge.json')).port; const up = async () => { try { return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };
    await run(['off'], '', { CONNECT_REAP_MS: '1200' }); assert.ok(await up(), 'still up for open windows'); await new Promise((r2) => setTimeout(r2, 2500)); assert.ok(!(await up())); assert.ok(!fs.existsSync(dataFile('route.json'))); } assert.ok(!fs.existsSync(dataFile('bridge.json'))); ok('off stops the bridge a little later, after open windows have switched');

  // repair: tool ids from before 0.6.5 (raw base64 signature) are neutralised in place, same file size; valid v2 ids are untouched
  {
    const dir = path.join(CFG, 'projects', 'p'); fs.mkdirSync(dir, { recursive: true }); const tf = path.join(dir, 's.jsonl');
    const line = (id) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
    fs.writeFileSync(tf, [line('call_1__tsig__EqQB+ab/cd=='), line('call_2__tsig__v2_QUJD-_x'), line('toolu_01abc')].join('\n') + '\n'); const size = fs.statSync(tf).size;
    let r = await run(['repair']); assert.match(r.stdout, /Repaired 1 old tool id/);
    const ids = fs.readFileSync(tf, 'utf8').trim().split('\n').map((l) => JSON.parse(l).message.content[0].id);
    assert.deepEqual(ids, ['call_1__tsig__x0_B_ab_cd__', 'call_2__tsig__v2_QUJD-_x', 'toolu_01abc']); assert.equal(fs.statSync(tf).size, size);
    r = await run(['repair']); assert.match(r.stdout, /Nothing to repair/);
    ok('repair neutralises old Gemini tool ids in place and leaves valid ids alone');
  }
  // update notice: a newer version in the repository is announced once at start-up and reported to the band; nothing installs by itself
  {
    const U = { CONNECT_UPDATE_URL: `http://127.0.0.1:${MOCK_PORT}/plugin.json` };
    r = await run(['update-check'], '', U); assert.match(r.stdout, /^UPDATE 99\.0\.0 \(installed: \d+\.\d+\.\d+\)\. Run: claude plugin marketplace update codetor && claude plugin update connect@codetor/);
    assert.equal(JSON.parse((await run(['json', 'now'])).stdout).update, '99.0.0');
    r = await run(['startup'], '', U); assert.match(JSON.parse(r.stdout).systemMessage, /connect 99\.0\.0 is available.*\/connect update/);
    r = await run(['startup'], '', U); assert.equal(r.stdout.trim(), '', 'told once per version');
    mockVersion = '0.0.1'; r = await run(['update-check'], '', U); assert.match(r.stdout, /^Up to date/); assert.equal(JSON.parse((await run(['json', 'now'])).stdout).update, '');
    ok('update notice: announced once per new version, shown in the band data, silent when up to date');
  }
  // an old settings file with a stored key in it (written by an early version, or brought back by a rewind) must never trap the user on that key
  {
    const K = 'sk-ant-LEFTOVER-KEY-1234567890'; await run(['off']); await run(['key', 'Anthropic (your own API key)'], K);
    const plant = () => { const c = settings(); c.env = { FOO: '1', ANTHROPIC_API_KEY: K, ANTHROPIC_MODEL: 'claude-opus-5-5', CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }; fs.writeFileSync(SETTINGS, JSON.stringify(c)); };
    const clean = () => { const x = settings().env; assert.ok(!x.ANTHROPIC_API_KEY && !x.ANTHROPIC_MODEL && !x.CLAUDE_CODE_DISABLE_ADVISOR_TOOL); assert.equal(x.FOO, '1'); assert.ok(!fs.readFileSync(SETTINGS, 'utf8').includes(K)); };
    plant(); await run(['off']); clean();
    plant(); await run(['use', 'claude']); clean(); await run(['off']); clean();
    plant(); r = await run(['startup']); clean(); assert.match(r.stdout, /removed an old API key/);
    ok('a stored key left in settings.json is removed by off, by claude and at start-up, and never comes back');
    plant(); r = await hook('/connect claude'); assert.equal(JSON.parse(r.stdout).decision, 'block'); assert.match(JSON.parse(r.stdout).reason, /^OK: Claude/); clean();
    r = await hook('/connect off'); assert.match(JSON.parse(r.stdout).reason, /Restored/); assert.equal((await hook('/connect gemini')).stdout.trim(), '');
    ok('/connect claude, off and status work without any model answering');
    const c = settings(); c.env.ANTHROPIC_API_KEY = 'users-own-key-123456'; fs.writeFileSync(SETTINGS, JSON.stringify(c));
    r = await run(['off']); assert.equal(settings().env.ANTHROPIC_API_KEY, 'users-own-key-123456'); assert.match(r.stdout, /API key that you set yourself/); assert.equal(JSON.parse((await run(['json', 'now'])).stdout).stray, true);
    ok("a key the user set themselves is left alone but pointed out");
    fs.writeFileSync(path.join(CFG, '.claude.json'), JSON.stringify({ customApiKeyResponses: { approved: [], rejected: ['ers-own-key-123456'] } }));
    assert.equal(JSON.parse((await run(['json', 'now'])).stdout).stray, false); delete c.env.ANTHROPIC_API_KEY; fs.writeFileSync(SETTINGS, JSON.stringify(c));
    assert.equal(JSON.parse((await run(['json', 'now'], '', { ANTHROPIC_API_KEY: 'users-own-key-123456' })).stdout).stray, false);
    assert.equal(JSON.parse((await run(['json', 'now'], '', { ANTHROPIC_API_KEY: 'another-key-7890123' })).stdout).stray, true); ok('no warning for a key the user declined in Claude Code');
    const cf = path.join(CFG, 'commands', 'connect.md'); assert.ok(fs.existsSync(cf)); await run(['cleanup']); assert.ok(!fs.existsSync(cf)); ok('cleanup removes the /connect command files');
  }
  {
    const c = settings(); c.env = { FOO: '1' }; fs.writeFileSync(SETTINGS, JSON.stringify(c)); fs.writeFileSync(path.join(CFG, '.claude.json'), '{}'); await run(['key', 'mockbearer'], KEY);
    r = await run(['use', 'mockbearer'], '', { ANTHROPIC_API_KEY: 'shell-key-1234567890' }); assert.equal(r.status, 0, r.stderr + r.stdout); assert.ok(!('ANTHROPIC_AUTH_TOKEN' in settings().env) && !('ANTHROPIC_API_KEY' in settings().env));
    r = await run(['use', 'mockbearer']); assert.ok(settings().env.ANTHROPIC_AUTH_TOKEN); assert.equal(JSON.parse((await run(['json', 'now'])).stdout).stray, false);
    r = await run(['use', 'claude']); assert.match(r.stdout, /Type \/login to sign in/); assert.equal(settings().env.ANTHROPIC_AUTH_TOKEN, '');
    await run(['off'], '', { CONNECT_SETTLE_MS: '200' }); await new Promise((res) => setTimeout(res, 1200)); assert.deepEqual(settings().env, { FOO: '1' });
    ok('users without a Claude login or with a shell key: nothing of theirs is hidden, and off leaves the settings exactly as before');
  }
  console.log(`OK: ${n} check groups passed`);
} catch (err) { console.error('ERROR:', err.message); process.exitCode = 1; }
finally { await run(['off']); mock.close(); fs.rmSync(T, { recursive: true, force: true }); }
