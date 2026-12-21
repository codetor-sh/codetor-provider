// /connect as an in-terminal dialog, like OpenCode: a dark box with a search field,
// Popular / Other providers, an "API key" field, then the model list with Free marks.
// The key is typed into the dialog's field: it goes to the plugin only, never to the model or the chat.
// Older Claude Code builds without plugin modules keep the commands/connect.md flow.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { DialogState, ModelRow, Now, Provider } from '../types'

const PANE = 'connect'
const LIST_ROWS = 12
const EMPTY: DialogState = { screen: 'providers', query: '', providers: [], active: '', model: '', own: true, routed: false, recent: [], canFallback: false, fallback: false, provider: '', models: [], def: '', note: '' }
const dialog = atom({ plugin: 'connect', key: 'dialog' } as const, EMPTY, { shape: 'dialog-1' })
const OWN: Now = { name: '', model: '', own: true, paid: false, stray: false, update: '' }
const now = atom({ plugin: 'connect', key: 'now' } as const, OWN)

const score = (text: string, q: string) => {
  const t = text.toLowerCase(), s = q.toLowerCase().trim()
  if (!s) return 1
  if (t.startsWith(s)) return 3
  if (t.includes(s)) return 2
  let i = 0
  for (const ch of t) if (ch === s[i]) i++
  return i === s.length ? 1 : 0
}
const kTokens = (n: number) => (n >= 1000000 ? `${Math.round(n / 100000) / 10}M` : n ? `${Math.round(n / 1000)}K` : '')

// only the command for this system is shown; when the system is unknown, all three
const PLATFORM = typeof process !== 'undefined' && process?.platform ? String(process.platform) : ''
const NODE_HOW = PLATFORM === 'win32' ? 'winget install OpenJS.NodeJS.LTS' : PLATFORM === 'darwin' ? 'brew install node' : PLATFORM === 'linux' ? 'sudo apt install nodejs' : 'Windows: winget install OpenJS.NodeJS.LTS  ·  macOS: brew install node  ·  Linux: sudo apt install nodejs'
const NO_NODE = `connect: Node.js is not installed on this computer. Run this command in a terminal: ${NODE_HOW}  (or get the installer at nodejs.org). Then restart Claude Code and type /connect.`

async function cli($: any, args: string[], stdin?: string) {
  for (const runtime of ['node', 'bun']) {
    let r
    try { r = await $.process.run([runtime, `${$.plugin.root}/cli/connect.mjs`, ...args], { timeoutMs: 120000, ...(stdin === undefined ? {} : { stdin }) }) } catch (err) { if (/ENOENT|not found|no such file/i.test(String(err))) continue; return { ok: false, out: String(err) } }
    return { ok: r.exitCode === 0, out: String(r.stdout + (r.stderr ? `\n${r.stderr}` : '')).trim() }
  }
  return { ok: false, out: NO_NODE }
}
// The band follows the route file, which any Claude Code window may have changed: it is read again after every switch and with every prompt.
async function refreshNow($: any) {
  const r = await cli($, ['json', 'now'])
  if (!r.ok) return
  try { const j = JSON.parse(r.out) as Now; await update($, now, () => ({ name: String(j.name || ''), model: String(j.model || ''), own: j.own !== false, paid: !!j.paid, stray: !!j.stray, update: String(j.update || '') })) } catch {}
}
function set($: any, patch: Partial<DialogState>) { return update($, dialog, s => ({ ...s, ...patch })) }
// A new screen drops the element that held the keys: take the keyboard back and put it on the screen's field.
async function show($: any, patch: Partial<DialogState>, field: string) {
  await set($, patch)
  await $.ui.open({ id: PANE, title: 'Connect a provider', focus: true, closeOnEscape: true, holdToasts: true })
  try { await $.ui.focus({ requestId: PANE, key: field }) } catch {}
}
async function finish($: any, text: string) {
  await refreshNow($)
  await $.ui.close({ id: PANE })
  $.ui.log(text)
  await set($, EMPTY)
}

// One plain sentence for the usual refusals; anything else shows the provider's own first line.
function explain(out: string) {
  if (/HTTP 402|credit|balance|billing|insufficient/i.test(out)) return 'This API account has no credit. Add funds at the provider, or pick another one.'
  if (/HTTP 429|quota|rate.?limit/i.test(out)) return 'The provider says its limit is reached. Try later or pick another model.'
  if (/HTTP 404|model.{0,20}(not found|not exist)|not supported/i.test(out)) return 'This model is not available with your key. Pick another one.'
  if (/HTTP 0/.test(out)) return 'The provider could not be reached. Check the internet connection.'
  return out.split('\n')[0].slice(0, 160)
}
async function openDialog($: any, preselect?: string) {
  const r = await cli($, ['json', 'providers'])
  if (!r.ok) return { text: r.out, isTextDisplayOnly: true as const }
  const j = JSON.parse(r.out)
  await set($, { ...EMPTY, providers: j.providers, active: j.active || '', model: j.model || '', own: j.own !== false, routed: !!j.routed, recent: j.recent || [], canFallback: !!j.canFallback, fallback: !!j.fallback })
  const opened = await $.ui.open({ id: PANE, title: 'Connect a provider', focus: true, closeOnEscape: true, holdToasts: true, rows: LIST_ROWS + 15 })
  if (!opened.isPlaced) return { text: `The dialog could not open here (${opened.reason}). Type /connect with a provider name instead.`, isTextDisplayOnly: true as const }
  if (preselect) {
    const p = (j.providers as Provider[]).find(x => score(x.name, preselect) >= 2 || x.id === preselect)
    if (p) await choose($, p)
  }
  // very first run: the tested providers are shown at once, the full catalogue joins when it has been downloaded
  if (j.partial) void (async () => {
    await cli($, ['refresh'])
    const full = await cli($, ['json', 'providers'])
    const s = await read($, dialog)
    if (full.ok && s.providers.length) await set($, { providers: JSON.parse(full.out).providers })
  })()
  return { text: 'Choose a provider in the dialog (Esc closes it).', isTextDisplayOnly: true as const }
}

async function choose($: any, p: Provider) {
  if (!p.hasKey) return show($, { screen: 'key', provider: p.name, query: '', note: '' }, 'apikey')
  return loadModels($, p.name)
}
async function loadModels($: any, name: string) {
  await set($, { screen: 'busy', provider: name, note: 'Loading models…' })
  const r = await cli($, ['json', 'models', name])
  if (!r.ok) return show($, { screen: 'providers', note: r.out.split('\n')[0] }, 'search')
  const j = JSON.parse(r.out)
  if (!j.rows.length) return connect($, name, j.def || '')
  return show($, { screen: 'models', models: j.rows, def: j.def, query: '', note: '' }, 'msearch')
}
async function saveKey($: any, raw: string) {
  const key = raw.trim()
  if (!key) return
  const s = await read($, dialog)
  await set($, { screen: 'busy', note: 'Saving the key…' })
  const r = await cli($, ['key', s.provider], `${key}\n`)
  if (!r.ok) return show($, { screen: 'key', note: r.out.split('\n')[0] }, 'apikey')
  return loadModels($, s.provider)
}
async function connect($: any, name: string, model: string) {
  await set($, { screen: 'busy', note: `Connecting ${name}${model ? ` (${model})` : ''}… checking the key` })
  const r = await cli($, ['use', name, ...(model ? [model] : [])])
  if (!r.ok) {
    // a rejected key is not kept: forget it and ask again
    if (/HTTP 401|api.?key not valid|API_KEY_INVALID|(invalid|incorrect).{0,12}api.?key/i.test(r.out)) {
      await cli($, ['forget', name])
      return show($, { screen: 'key', provider: name, note: 'The key was rejected. Paste a valid key.' }, 'apikey')
    }
    return show($, { screen: 'models', note: explain(r.out) }, 'msearch')
  }
  // already behind the router: the switch is instant; the very first switch waits for Claude Code to pick up the address
  if (!(await read($, dialog)).routed) { await set($, { note: 'Switching…' }); await cli($, ['settle']) }
  return finish($, `Now using ${name}${model ? ` · ${model}` : ''}. Same conversation. Back to your own Claude: /connect claude`)
}

async function ownClaude($: any) {
  await set($, { screen: 'busy', provider: '', note: 'Switching to your own Claude account…' })
  const routed = (await read($, dialog)).routed
  const r = await cli($, ['use', 'claude'])
  if (r.ok && !routed) await cli($, ['settle'])
  return finish($, r.ok ? 'Now using your own Claude account (/login). Same conversation.' : r.out)
}
async function toggleFallback($: any) {
  const s = await read($, dialog)
  const r = await cli($, ['fallback', s.fallback ? 'off' : 'on'])
  return set($, r.ok ? { fallback: !s.fallback, note: '' } : { note: r.out.split('\n')[0] })
}

// /connect update: the two plugin commands are run here, so the user types nothing in a terminal.
async function runUpdate($: any) {
  const say = (text: string) => ({ text, isTextDisplayOnly: true as const })
  const manual = 'Run this in a terminal, then restart Claude Code:  claude plugin marketplace update codetor && claude plugin update connect@codetor'
  try {
    for (const argv of [['claude', 'plugin', 'marketplace', 'update', 'codetor'], ['claude', 'plugin', 'update', 'connect@codetor']]) {
      const r = await $.process.run(argv, { timeoutMs: 180000 })
      if (r.exitCode !== 0) return say(`The update did not finish (${String(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 160)}). ${manual}`)
    }
  } catch { return say(`The update could not be started from here. ${manual}`) }
  await cli($, ['update-check'])
  await refreshNow($)
  return say('connect is updated. Restart Claude Code to use the new version.')
}
async function runUninstall($: any) {
  const say = (text: string) => ({ text, isTextDisplayOnly: true as const })
  const manual = 'Finish in a terminal:  claude plugin uninstall connect@codetor && claude plugin marketplace remove codetor'
  const c = await cli($, ['cleanup'])
  if (!c.ok) return say(`${c.out.split('\n')[0]} ${manual}`)
  try {
    for (const argv of [['claude', 'plugin', 'uninstall', 'connect@codetor'], ['claude', 'plugin', 'marketplace', 'remove', 'codetor']]) {
      const r = await $.process.run(argv, { timeoutMs: 120000 })
      if (r.exitCode !== 0) return say(`Claude Code is back to its plain setup. ${manual}`)
    }
  } catch { return say(`Claude Code is back to its plain setup. ${manual}`) }
  return say('connect is removed and Claude Code is back to its plain setup. Restart Claude Code. Your stored keys are still in the "connect" folder of the Claude Code config folder; delete it if you do not need them.')
}
async function handle($: any, e: any, next: any) {
  const args = String(e.args || '').trim()
  if (/^update$/i.test(args)) return runUpdate($)
  if (/^uninstall$/i.test(args)) return runUninstall($)
  if (/^(off|claude|status)$/i.test(args)) {
    const a = args.toLowerCase()
    const r = await cli($, a === 'claude' ? ['use', 'claude'] : [a])
    if (a !== 'status') await refreshNow($)
    const text = !r.ok || a === 'status' ? r.out : a === 'off' ? 'connect is switched off: plain Claude Code with your own account (/login).' : 'Now using your own Claude account (/login). Same conversation.'
    return { text, isTextDisplayOnly: true as const }
  }
  if (args && /\s/.test(args)) return next(e) // "forget x", "<provider> <model>" and other forms keep the text flow (the band catches up with the next prompt)
  return openDialog($, args || undefined)
}
export const register: Register = on => {
  on('command.run', { command: 'connect' }, handle)
  on('command.run', { command: 'connect:connect' }, handle)

  on('session.start', async ($, e, next) => { void refreshNow($); return next(e) })
  on('prompt.submit', async ($, e, next) => { void refreshNow($); return next(e) })
  on('turn.complete', async ($, e, next) => { void refreshNow($); return next(e) })

  // While another provider answers, a yellow line above the prompt always says which one and which model.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const n = await read($, now)
    const other = !n.own && !!n.name
    if (e.props.hasSurvey || (!other && !n.stray && !n.update)) return next(e)
    const { Box, Text } = $.ui.resolve(e) as any
    return (
      <Box gap="sm">
        {other && <Text color="warning" bold>● {n.model || n.name}</Text>}
        {other && n.model ? <Text color="warning">{n.name}</Text> : ''}
        {other && <Text dimColor>{n.paid ? 'billed to your API key' : 'not Claude'} · /connect claude to go back</Text>}
        {!other && n.stray ? <Text color="warning">● An API key is used instead of your /login · restart Claude Code; if it stays, see /connect status</Text> : ''}
        {n.update ? <Text color="warning">{other ? '· ' : ''}connect {n.update} is available</Text> : ''}
        {n.update ? <Text dimColor>type /connect update</Text> : ''}
      </Box>
    )
  })

  on('ui.close', async ($, e, next) => {
    if (e.id !== PANE) return next(e)
    // Esc on the key or model screen goes one step back, to the provider list; Esc on the list closes
    const s = await read($, dialog)
    if (e.origin?.kind === 'person' && (s.screen === 'key' || s.screen === 'models')) {
      await show($, { screen: 'providers', query: '', note: '' }, 'search')
      return { deny: 'back to the provider list' }
    }
    await set($, EMPTY)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e) as any
    const s = await read($, dialog)
    const head = (title: string) => (
      <Box justifyContent="space-between">
        <Text bold>{title}</Text>
        <Text dimColor>{s.screen === 'providers' ? 'esc close' : 'esc back'}</Text>
      </Box>
    )
    const note = s.note ? <Text color="warning">{s.note}</Text> : <Text> </Text>

    if (s.screen === 'busy') return <Box flexDirection="column" paddingX={2}>{head(s.provider ? `Connect ${s.provider}` : 'Connect a provider')}<Text dimColor>{s.note}</Text></Box>

    if (s.screen === 'key') {
      return (
        <Box flexDirection="column" paddingX={2}>
          {head(`Connect ${s.provider}`)}
          <Text> </Text>
          <Input key="apikey" label="API key " placeholder="paste the key and press Enter" submitLabel="Submit" autoFocus onSubmit={(v: string) => saveKey($, v)} />
          <Text> </Text>
          {note}
          <Text dimColor>The key is stored on this computer only. It is not sent to the model or kept in the chat.</Text>
        </Box>
      )
    }

    if (s.screen === 'models') {
      const rows = s.models
        .map((m: ModelRow) => ({ m, sc: Math.max(score(m.id, s.query), score(m.name, s.query)) }))
        .filter(x => x.sc > 0)
        .sort((a, b) => b.sc - a.sc || Number(b.m.id === s.def) - Number(a.m.id === s.def) || Number(b.m.free) - Number(a.m.free))
        .slice(0, LIST_ROWS)
      return (
        <Box flexDirection="column" paddingX={2}>
          {head(`${s.provider} · models`)}
          <Input key="msearch" placeholder="Search" autoFocus onInput={(v: string) => set($, { query: v })} onSubmit={() => rows[0] && connect($, s.provider, rows[0].m.id)} />
          {note}
          {rows.length === 0 && <Text dimColor>No model matches.</Text>}
          {rows.map(({ m }) => (
            <Button key={`m:${m.id}`} plain onPress={() => connect($, s.provider, m.id)}>
              {m.name}
              {m.free ? <Text color="success"> Free</Text> : ''}
              <Text dimColor>{m.id !== m.name ? `  ${m.id}` : ''}{m.ctx ? `  · ${kTokens(m.ctx)}` : ''}{m.id === s.def ? '  · recommended' : ''}</Text>
            </Button>
          ))}
          <Text dimColor>↑↓ move · enter select · esc back</Text>
        </Box>
      )
    }

    // providers
    const hits = s.providers
      .map((p: Provider) => ({ p, sc: Math.max(score(p.name, s.query), score(p.id, s.query)) }))
      .filter(x => x.sc > 0)
    const popular = hits.filter(x => x.p.popular).map(x => x.p)
    const other = hits.filter(x => !x.p.popular).sort((a, b) => b.sc - a.sc).map(x => x.p)
    const room = Math.max(0, LIST_ROWS - popular.length - 1)
    const row = (p: Provider) => (
      <Button key={`p:${p.name}`} plain onPress={() => choose($, p)}>
        {p.name}
        {p.active ? <Text color="success"> ● active</Text> : ''}
        <Text dimColor>{p.hasKey ? '  ✓ key' : ''}{p.free ? '  · free models' : ''}</Text>
      </Button>
    )
    const showClaude = score('claude your own account login', s.query) > 0
    const now = s.own ? 'Claude · your own account' : `${s.active}${s.model ? ` · ${s.model}` : ''}`
    const recent = s.query ? [] : s.recent.filter(r => !(r.provider === s.active && r.model === s.model))
    return (
      <Box flexDirection="column" paddingX={2}>
        {head('Connect a provider')}
        <Text dimColor>Now: <Text color="success">{now}</Text></Text>
        <Input key="search" placeholder="Search" autoFocus onInput={(v: string) => set($, { query: v })} onSubmit={() => { const first = popular[0] || other[0]; if (first) choose($, first) }} />
        {note}
        {showClaude && <Button key="p:claude" plain onPress={() => ownClaude($)}>Claude <Text dimColor>your own account (/login), no key</Text>{s.own ? <Text color="success"> ● active</Text> : ''}</Button>}
        {showClaude && s.canFallback && <Button key="o:fallback" plain onPress={() => toggleFallback($)}>  At the plan limit use my Anthropic API key <Text color={s.fallback ? 'success' : undefined} dimColor={!s.fallback}>{s.fallback ? '[on]' : '[off]'}</Text></Button>}
        {recent.length > 0 && <Text dimColor>Recent</Text>}
        {recent.map(r => <Button key={`r:${r.provider}:${r.model}`} plain onPress={() => connect($, r.provider, r.model)}>{r.model} <Text dimColor>{r.provider}</Text></Button>)}
        {popular.length > 0 && <Text dimColor>Popular</Text>}
        {popular.map(row)}
        {other.length > 0 && room > 0 && <Text dimColor>Other ({other.length})</Text>}
        {other.slice(0, room).map(row)}
        {hits.length === 0 && <Text dimColor>No provider matches "{s.query}".</Text>}
        <Text dimColor>type to search {s.providers.length} providers · ↑↓ move · enter select · esc close</Text>
        <Text dimColor>Switching keeps this conversation. /connect off removes every change.</Text>
      </Box>
    )
  })
}
