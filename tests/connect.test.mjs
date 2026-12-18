// connect CLI testi (Node, platformdan asılı deyil): saxta Anthropic/OpenAI serveri + real CLI prosesləri. İşlət: node tests/connect.test.mjs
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

const mock = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const okKey = req.headers['x-api-key'] === KEY || req.headers.authorization === `Bearer ${KEY}`;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!okKey) return send(401, { error: 'bad key' });
    if (req.url.startsWith('/v1/models')) return send(200, { data: [{ id: 'alpha' }, { id: 'beta-free' }] });
    if (req.url === '/v1/messages') return send(200, { type: 'message' });
    if (req.url === '/v1/chat/completions') return send(200, { id: 'x', choices: [{ finish_reason: 'stop', message: { content: 'pong' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    send(404, {});
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

const env = { ...process.env, CLAUDE_CONFIG_DIR: CFG, CONNECT_PRESETS: presets, CONNECT_NO_BROWSER: '1' };
for (const k of Object.keys(env)) if (k.startsWith('ANTHROPIC')) delete env[k];
// spawnSync saxta serveri (eyni proses) bloklayardı: asinxron işlədirik
const readJsonT = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const run = (args, input) => new Promise((resolve) => {
  const c = spawn(process.execPath, [CLI, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
  c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
  const t = setTimeout(() => c.kill(), 60000); c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  c.stdin.end(input ?? '');
});
const settings = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const dataFile = (f) => path.join(CFG, 'connect', f);
let n = 0; const ok = (m) => { n += 1; console.log('  ✓', m); };
const bridgeUp = async () => { try { return (await fetch(`http://127.0.0.1:${BR_PORT}/health`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };

try {
  let r = await run(['list']); assert.match(r.stdout, /1\) MockAnthropic/); assert.match(r.stdout, /körpü → 127\.0\.0\.1:18999/); assert.ok(!r.stdout.includes('açar var')); ok('list: provayderlər və körpü işarəsi');

  r = await run(['use', 'mockbearer']); assert.equal(r.status, 1); assert.match(r.stderr, /AÇAR_YOXDUR/); ok('açarsız use rədd edilir');

  r = await run(['key', 'MockBearer'], KEY); assert.equal(r.status, 0, r.stderr); // newline-sız boru
  r = await run(['key', 'MockAnthropic'], KEY + '\n'); assert.equal(r.status, 0);
  r = await run(['key', 'MockBridged'], KEY); assert.equal(r.status, 0);
  r = await run(['keys']); assert.match(r.stdout, /MockBearer: açar VAR/); assert.ok(!r.stdout.includes(KEY));
  if (process.platform !== 'win32') assert.equal((fs.statSync(dataFile('keys.json')).mode & 0o777).toString(8), '600');
  ok('key: boru ilə (newline-sız də), keys dəyərsiz, keys.json 600');

  r = await run(['models', 'mockbearer']); assert.ok(r.stdout.indexOf('beta-free  [FREE]') >= 0 && r.stdout.indexOf('beta-free  [FREE]') < r.stdout.indexOf('alpha')); ok('models: FREE əvvəldə');

  r = await run(['use', 'mockbearer']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.match(r.stdout, /^TAMAM/); assert.ok(!r.stdout.includes(KEY));
  let e = settings().env; assert.equal(e.ANTHROPIC_BASE_URL, `http://127.0.0.1:${MOCK_PORT}`); assert.equal(e.ANTHROPIC_AUTH_TOKEN, KEY); assert.equal(e.ANTHROPIC_MODEL, 'beta-free'); assert.equal(e.EXTRA_ONE, 'e1'); assert.equal(e.CLAUDE_CODE_DISABLE_ADVISOR_TOOL, '1'); assert.equal(e.FOO, '1'); assert.equal(settings().theme, 'dark');
  assert.ok(fs.existsSync(path.join(CFG, 'settings.json.connect.bak'))); ok('use: ayarlar yazıldı, mövcud ayarlar saxlandı, yedək alındı');

  r = await run(['use', 'mockanthropic']); e = settings().env; assert.equal(e.ANTHROPIC_API_KEY, KEY); assert.equal(e.ANTHROPIC_AUTH_TOKEN, undefined); assert.equal(e.EXTRA_ONE, undefined); assert.equal(e.CLAUDE_CODE_DISABLE_ADVISOR_TOOL, undefined); assert.equal(e.FOO, '1'); ok('provayder dəyişəndə əvvəlkinin qalığı (EXTRA_ONE, AUTH_TOKEN) silinir, api_key rejimi');

  r = await run(['status']); assert.match(r.stdout, /Aktiv: MockAnthropic/); assert.ok(!r.stdout.includes(KEY)); ok('status açarı göstərmir');

  r = await run(['off']); e = settings().env; assert.match(r.stdout, /Geri qaytarıldı/); assert.equal(e.ANTHROPIC_MODEL, 'old-model'); assert.equal(e.FOO, '1'); assert.equal(e.ANTHROPIC_API_KEY, undefined); assert.equal(e.ANTHROPIC_BASE_URL, undefined); ok('off: ilkin ayarlar (old-model) bərpa olundu');

  fs.writeFileSync(dataFile('keys.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')), MockBearer: 'WRONG' }));
  const before = fs.readFileSync(SETTINGS, 'utf8'); r = await run(['use', 'mockbearer']); assert.equal(r.status, 1); assert.match(r.stderr, /Yazılmadı/); assert.equal(fs.readFileSync(SETTINGS, 'utf8'), before); ok('səhv açar: yoxlama keçmir, settings dəyişmir');
  r = await run(['key', 'MockBearer'], KEY);

  // "Claude" = öz hesab: açar lazım deyil, off kimi işləyir (anthropic API açarı yanlış olsa belə)
  r = await run(['use', 'claude']); assert.equal(r.status, 0); assert.match(r.stdout, /Geri qaytarıldı|standart rejimdədir/); assert.ok(!/AÇAR_YOXDUR|401|Yoxlama/.test(r.stdout + r.stderr)); ok('use claude: açarsız, öz hesaba qayıdır');
  r = await run(['list']); assert.match(r.stdout, /^0\) Claude \(öz hesabın/m); ok('list: 0) Claude (öz hesabın) birinci');
  // forget: açarı sıfırlamaq
  await run(['key', 'MockApi'], KEY).catch(() => {}); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /Silindi: MockBearer/); assert.ok(!('MockBearer' in readJsonT(dataFile('keys.json')))); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /yoxdur/);
  await run(['key', 'MockBearer'], KEY); await run(['use', 'MockBearer']); r = await run(['forget', 'MockBearer']); assert.match(r.stdout, /Aktiv provayder idi/); assert.match((await run(['status'])).stdout, /standart/i);
  await run(['key', 'MockBearer'], KEY); ok('forget: açar silinir, təkrarda "yoxdur" deyir, aktiv idisə öz hesaba qayıdır');
  // hook: /connect-key açarı modeldən əvvəl tutur və bloklayır
  const hook = (prompt) => run(['hook-key'], JSON.stringify({ prompt }));
  r = await hook('salam, adi mesaj'); assert.equal(r.stdout.trim(), ''); ok('hook: adi prompta toxunmur');
  r = await hook('/connect-key mockbearer  "Bearer sk-test-KEY1234567890abcd"  '); let hj = JSON.parse(r.stdout); assert.equal(hj.decision, 'block'); assert.ok(!r.stdout.includes('KEY1234567890abcd')); assert.match(hj.reason, /açar saxlandı \(sk-test…abcd, 25 simvol\)/);
  assert.equal(JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')).MockBearer, 'sk-test-KEY1234567890abcd'); ok('hook: açar saxlanır (Bearer/dırnaq təmizlənir), bloklanır, cavabda açar yoxdur, barmaq izi var');
  // pending + model: açar saxlanan kimi keçid də olur
  await run(['pending', 'MockBearer', 'beta-free']); await run(['off']); fs.writeFileSync(dataFile('keys.json'), '{}');
  r = await hook('/connect-key sk-wrong-KEY-0000000000abcdef'); assert.match(JSON.parse(r.stdout).reason, /Yoxlama alınmadı[\s\S]*yenidən yaz/); await run(['pending', 'MockBearer', 'beta-free']);
  r = await hook('/connect-key ' + KEY); hj = JSON.parse(r.stdout); assert.match(hj.reason, /MockBearer: açar saxlandı/); assert.match(hj.reason, /TAMAM/); assert.ok(!r.stdout.includes('KEY1234567890abcd'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(CFG, 'settings.json'), 'utf8')).env.ANTHROPIC_MODEL, 'beta-free'); ok('hook: pending olanda açar saxlanır VƏ keçid avtomatik olur');
  await run(['pending', 'MockBearer', 'beta-free']); await run(['off']); fs.writeFileSync(dataFile('keys.json'), '{}');
  await run(['pending', 'NewProv']); r = await hook('/connect-key PENDING-KEY-ABCDEFGHIJK-1234'); assert.equal(JSON.parse(fs.readFileSync(dataFile('keys.json'), 'utf8')).NewProv, 'PENDING-KEY-ABCDEFGHIJK-1234'); ok('hook: pending provayderə yazılır');
  r = await hook('/connect-key zzzkey-LONGER-than12'); assert.match(JSON.parse(r.stdout).reason, /Hansı provayder/); assert.ok(readJsonT(dataFile('scrub.json')).some((e) => e.k === 'zzzkey-LONGER-than12')); r = await hook('/connect-key'); assert.match(JSON.parse(r.stdout).reason, /Açar yazılmayıb/); ok('hook: provayder/açar çatışmayanda başa düşülən xəta');
  await run(['key', 'MockBearer'], KEY); await run(['key', 'MockBridged'], KEY); await run(['key', 'MockApiKey'], KEY);
  // scrub: jurnallardan açarı eyni uzunluqla silir
  const proj = path.join(CFG, 'projects', 'p'); fs.mkdirSync(proj, { recursive: true });
  const line = JSON.stringify({ type: 'queue-operation', content: '/connect-key ' + KEY }) + '\nbaşqa sətir\n'; fs.writeFileSync(path.join(proj, 's.jsonl'), line); fs.writeFileSync(path.join(CFG, 'history.jsonl'), line);
  r = await run(['scrub']); assert.match(r.stdout, /Təmizləndi: 2/); for (const f of [path.join(proj, 's.jsonl'), path.join(CFG, 'history.jsonl')]) { const c = fs.readFileSync(f, 'utf8'); assert.ok(!c.includes(KEY)); assert.equal(c.length, line.length); assert.ok(c.includes('başqa sətir')); }
  ok('scrub: jurnaldan və history-dən açar silinir, uzunluq və qalan məzmun qalır');

  // (köhnə brauzer formu ləğv edildi)
  // körpü
  r = await run(['use', 'mockbridged']); assert.equal(r.status, 0, r.stderr + r.stdout); assert.match(r.stdout, /Körpü işləyir/); assert.ok(await bridgeUp());
  e = settings().env; assert.equal(e.ANTHROPIC_BASE_URL, `http://127.0.0.1:${BR_PORT}`); assert.notEqual(e.ANTHROPIC_AUTH_TOKEN, KEY); assert.ok(!fs.readFileSync(SETTINGS, 'utf8').includes(KEY)); ok('körpü: işə düşür, settings-də real açar yoxdur');
  r = await run(['status']); assert.match(r.stdout, /körpü: işləyir/);
  process.kill(JSON.parse(fs.readFileSync(dataFile('bridge.json'), 'utf8')).pid); await new Promise((r2) => setTimeout(r2, 600));
  assert.match((await run(['status'])).stdout, /DAYANIB/); r = await run(['ensure']); assert.match(r.stdout, /bərpa/); assert.ok(await bridgeUp()); ok('körpü dayananda status xəbər verir, ensure bərpa edir');
  await run(['off']); await new Promise((r2) => setTimeout(r2, 600)); assert.ok(!(await bridgeUp())); assert.ok(!fs.existsSync(dataFile('bridge.json'))); ok('off körpünü söndürür');

  console.log(`OK: ${n} yoxlama qrupu keçdi`);
} catch (err) { console.error('XƏTA:', err.message); process.exitCode = 1; }
finally { await run(['off']); mock.close(); fs.rmSync(T, { recursive: true, force: true }); }
