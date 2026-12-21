import { expect, test } from 'claude-code/testing'

const PANE = (surface: 'terminal' | 'desktop') => ({
  plugin: 'connect', surface, component: 'Pane', requestId: 'connect',
  props: { title: 'Connect a provider', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 22 }, view: {} },
} as const)

const PROVIDERS = {
  active: '', model: '',
  providers: [
    { n: 1, name: 'Anthropic (your own API key)', id: 'anthropic', popular: true, hasKey: false, free: false, tested: true, active: false },
    { n: 2, name: 'Gemini (Google)', id: 'google', popular: true, hasKey: false, free: true, tested: true, active: false },
    { n: 3, name: 'DeepSeek', id: 'deepseek', popular: true, hasKey: true, free: false, tested: true, active: false },
    { n: 4, name: 'Zeta Cloud', id: 'zeta', popular: false, hasKey: false, free: false, tested: false, active: false },
  ],
}
const MODELS = { provider: 'Gemini (Google)', def: 'gemini-flash-latest', hasKey: true, rows: [
  { id: 'gemini-pro-latest', name: 'Gemini Pro', free: false, ctx: 1048576 },
  { id: 'gemini-flash-latest', name: 'Gemini Flash', free: true, ctx: 1048576 },
] }
const KEY = 'SECRET-test-key-0123456789'

for (const surface of ['terminal', 'desktop'] as const) {
  test(`dialog on ${surface}: search, key field, model list, switch; the key reaches only the CLI's stdin`, async ($, on) => {
    const calls: { argv: string[]; stdin?: string }[] = []
    const logs: string[] = []
    let closed = 0
    on('process.run', (_, e: any) => {
      if (e.argv.slice(2).join(' ') !== 'json now') calls.push({ argv: e.argv, stdin: e.init?.stdin })
      const a = e.argv.slice(2).join(' ')
      const out = a === 'json providers' ? JSON.stringify(PROVIDERS)
        : a.startsWith('json models') ? JSON.stringify(MODELS)
        : a.startsWith('key ') ? 'Key saved (SECRET-…6789, 26 chars).'
        : a.startsWith('use ') ? 'OK: Gemini (Google) (model: gemini-flash-latest) — check passed.'
        : ''
      return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.focus', () => ({ value: undefined }))
    on('ui.close', () => { closed++; return { value: undefined } })
    on('ui.log', (_, e: any) => { logs.push(e.text); return { value: undefined } })

    const r = await $.command.run({ command: 'connect' })
    expect(r.text).toMatch(/Choose a provider/)

    const ui = await $.ui.mount(PANE(surface))
    expect((await ui.find({ type: 'Text', text: /^Popular$/ }))?.text).toBe('Popular')
    expect(await ui.find({ type: 'Button', key: 'p:Zeta Cloud' })).toBeTruthy()

    await ui.input({ key: 'search', text: 'gem', kind: 'change' })
    expect(await ui.find({ type: 'Button', key: 'p:Zeta Cloud' })).toBeUndefined()

    await ui.press({ key: 'p:Gemini (Google)' })
    expect(await ui.find({ type: 'Input', key: 'apikey' })).toBeTruthy()

    await ui.input({ key: 'apikey', text: `  ${KEY}  ` })
    const keyCall = calls.find(c => c.argv.includes('key'))
    expect(keyCall?.stdin).toBe(`${KEY}\n`)
    expect(calls.every(c => !c.argv.join(' ').includes(KEY))).toBe(true)

    expect(await ui.find({ type: 'Button', key: 'm:gemini-flash-latest' })).toBeTruthy()
    await ui.press({ key: 'm:gemini-flash-latest' })
    expect(calls.filter(c => c.argv[2] !== 'settle').at(-1)?.argv.slice(2)).toEqual(['use', 'Gemini (Google)', 'gemini-flash-latest'])
    expect(closed).toBe(1)
    expect(logs.join('\n')).toMatch(/Now using Gemini/)
    expect(logs.join('\n').includes(KEY)).toBe(false)
    await ui.unmount()
  })
}

test('a provider with a saved key skips the key field; off and status run without the dialog', async ($, on) => {
  const calls: string[] = []
  on('process.run', (_, e: any) => {
    const a = e.argv.slice(2).join(' '); if (a !== 'json now') calls.push(a)
    const out = a === 'json providers' ? JSON.stringify(PROVIDERS) : a.startsWith('json models') ? JSON.stringify({ ...MODELS, provider: 'DeepSeek' }) : a === 'off' ? 'Restored: Claude Code works with Anthropic again.' : 'Mode: default'
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.focus', () => ({ value: undefined }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))

  await $.command.run({ command: 'connect' })
  const ui = await $.ui.mount(PANE('terminal'))
  await ui.press({ key: 'p:DeepSeek' })
  expect(await ui.find({ type: 'Input', key: 'apikey' })).toBeUndefined()
  expect(await ui.find({ type: 'Input', key: 'msearch' })).toBeTruthy()
  await ui.unmount()

  expect((await $.command.run({ command: 'connect', args: 'off' })).text).toMatch(/switched off: plain Claude Code/)
  expect((await $.command.run({ command: 'connect', args: 'claude' })).text).toMatch(/your own Claude account/)
  expect(calls).toContain('use claude')
  expect((await $.command.run({ command: 'connect', args: 'status' })).text).toMatch(/Mode/)
  expect(calls).toContain('off')
})

test('choosing Claude asks for no key and returns to the own account', async ($, on) => {
  const calls: string[] = []; const logs: string[] = []
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); if (a !== 'json now') calls.push(a); return { value: { exitCode: 0, stdout: a === 'json providers' ? JSON.stringify(PROVIDERS) : 'Restored', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined }))
  on('ui.log', (_, e: any) => { logs.push(e.text); return { value: undefined } })
  await $.command.run({ command: 'connect' })
  const ui = await $.ui.mount(PANE('terminal')); await ui.press({ key: 'p:claude' }); await ui.unmount()
  expect(calls).toEqual(['json providers', 'use claude', 'settle'])
  expect(logs.join()).toMatch(/your own Claude account/)
})

test('a computer without Node gets install instructions, not a crash', async ($, on) => {
  on('process.run', () => ({ deny: 'spawn node ENOENT' }))
  expect((await $.command.run({ command: 'connect' })).text).toMatch(/Node.js is not installed/)
})

test('behind the router: the current model is shown, a recent model switches in one step with no wait, the limit fallback toggles', async ($, on) => {
  const calls: string[] = []; const logs: string[] = []
  const state = { ...PROVIDERS, active: 'DeepSeek', model: 'deepseek-flash', own: false, routed: true, canFallback: true, fallback: false, recent: [{ provider: 'DeepSeek', model: 'deepseek-flash' }, { provider: 'Gemini (Google)', model: 'gemini-flash-latest' }] }
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); if (a !== 'json now') calls.push(a); return { value: { exitCode: 0, stdout: a === 'json providers' ? JSON.stringify(state) : 'OK', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined }))
  on('ui.log', (_, e: any) => { logs.push(e.text); return { value: undefined } })
  await $.command.run({ command: 'connect' })
  const ui = await $.ui.mount(PANE('terminal'))
  expect(await ui.find({ type: 'Text', text: /DeepSeek · deepseek-flash/ })).toBeTruthy()
  expect(await ui.find({ type: 'Button', key: 'r:DeepSeek:deepseek-flash' })).toBeUndefined() // the active one is not offered again
  await ui.press({ key: 'o:fallback' })
  expect(calls.at(-1)).toBe('fallback on')
  await ui.press({ key: 'r:Gemini (Google):gemini-flash-latest' })
  await ui.unmount()
  expect(calls.slice(-1)).toEqual(['use Gemini (Google) gemini-flash-latest'])
  expect(calls).not.toContain('settle')
  expect(logs.join()).toMatch(/Now using Gemini \(Google\) · gemini-flash-latest\. Same conversation/)
})

test('while another provider answers, a yellow line above the prompt names the model and the provider; on the own Claude account there is none', async ($, on) => {
  let nowJson = JSON.stringify({ name: 'OpenAI (GPT)', model: 'gpt-5.6', own: false })
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); return { value: { exitCode: 0, stdout: a === 'json now' ? nowJson : a === 'json providers' ? JSON.stringify(PROVIDERS) : 'OK', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined })); on('ui.log', () => ({ value: undefined }))
  const BAND = { plugin: 'connect', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3 } } as const
  await $.command.run({ command: 'connect', args: 'claude' }) // any switch refreshes the band
  let ui = await $.ui.mount(BAND)
  const model = await ui.find({ type: 'Text', text: /gpt-5\.6/ })
  expect(model?.props?.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /OpenAI \(GPT\)/ })).toBeTruthy()
  await ui.unmount()
  nowJson = JSON.stringify({ name: 'Claude (your own login)', model: '', own: true })
  await $.command.run({ command: 'connect', args: 'claude' })
  ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /gpt-5\.6/ })).toBeUndefined()
  await ui.unmount()
})

test('a new version is announced above the prompt even on the own Claude account; /connect update runs the two plugin commands', async ($, on) => {
  const runs: string[] = []
  on('process.run', (_, e: any) => { runs.push(e.argv.join(' ')); const a = e.argv.slice(2).join(' '); return { value: { exitCode: 0, stdout: a === 'json now' ? JSON.stringify({ name: '', model: '', own: true, update: runs.some(x => x.startsWith('claude plugin update')) ? '' : '0.9.9' }) : 'OK', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined })); on('ui.log', () => ({ value: undefined }))
  const BAND = { plugin: 'connect', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3 } } as const
  await $.command.run({ command: 'connect', args: 'claude' })
  let ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /connect 0\.9\.9 is available/ }))?.props?.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: /\/connect update/ })).toBeTruthy()
  await ui.unmount()
  const r = await $.command.run({ command: 'connect', args: 'update' })
  expect(r.text).toMatch(/updated\. Restart Claude Code/)
  expect(runs).toContain('claude plugin marketplace update codetor')
  expect(runs).toContain('claude plugin update connect@codetor')
  ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /is available/ })).toBeUndefined()
  await ui.unmount()
})

test('on the own Claude account with nothing to update, no line is drawn above the prompt, whatever keys the user has set', async ($, on) => {
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ name: '', model: '', own: true, paid: false, stray: true, update: '' }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.command.run({ command: 'connect', args: 'claude' })
  const ui = await $.ui.mount({ plugin: 'connect', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3 } } as const)
  expect(await ui.find({ type: 'Text', text: /API key|available|Claude/ })).toBeUndefined()
  await ui.unmount()
})

test('favourites, a local server and ChatGPT sign-in in the dialog', async ($, on) => {
  const calls: string[] = []; let signedIn = false; let now: any = { name: 'ChatGPT (your plan)', model: 'gpt-plan', own: false, plan: 'chatgpt' }
  const list = () => ({ ...PROVIDERS, favorites: [{ provider: 'DeepSeek', model: 'deepseek-chat' }], recent: [], routed: true, providers: [...PROVIDERS.providers,
    { n: 5, name: 'ChatGPT (your plan)', id: 'chatgpt', popular: true, hasKey: signedIn, oauth: true, free: false, tested: false, active: false },
    { n: 6, name: 'Ollama (this computer)', id: 'ollama', popular: true, hasKey: true, local: true, free: true, tested: false, active: false }] })
  on('process.run', (_, e: any) => {
    const a = e.argv.slice(2).join(' '); if (a !== 'json now') calls.push(a); if (a === 'login chatgpt') signedIn = true
    const out = a === 'json now' ? JSON.stringify(now) : a === 'json providers' ? JSON.stringify(list()) : a.startsWith('json models') ? JSON.stringify({ provider: 'ChatGPT (your plan)', def: 'gpt-plan', hasKey: true, rows: [{ id: 'gpt-plan', name: 'GPT Plan', free: false, ctx: 1 }] }) : a.startsWith('use ') ? 'OK: x' : a === 'usage' ? 'Usage since today' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined })); on('ui.log', () => ({ value: undefined }))
  expect((await $.command.run({ command: 'connect', args: 'usage' })).text).toMatch(/Usage since/)
  await $.command.run({ command: 'connect' }); const ui = await $.ui.mount(PANE('terminal'))
  expect(await ui.find({ type: 'Text', text: /running, no key/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Continue with ChatGPT/ })).toBeTruthy()
  await ui.press({ key: 'p:ChatGPT (your plan)' })
  expect(calls).toContain('login chatgpt'); expect(await ui.find({ type: 'Input', key: 'apikey' })).toBeUndefined(); expect(await ui.find({ type: 'Button', key: 'm:gpt-plan' })).toBeTruthy()
  await $.command.run({ command: 'connect' }); await ui.press({ key: 'f:DeepSeek:deepseek-chat' })
  expect(calls).toContain('use DeepSeek deepseek-chat'); await ui.unmount()
})

test('typed forms run without the model: provider + model, forget; free text still goes on; a pasted key is not used', async ($, on) => {
  const calls: string[] = []; let passed = 0
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); if (!a.startsWith('json')) calls.push(a); return { value: { exitCode: 0, stdout: a === 'json providers' ? JSON.stringify(PROVIDERS) : a.startsWith('use ') ? 'OK: x' : a.startsWith('forget') ? 'Deleted the DeepSeek key.' : '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('command.run', () => { passed++; return { text: 'model' } })
  expect((await $.command.run({ command: 'connect', args: 'deepseek deepseek-flash' })).text).toMatch(/Now using DeepSeek · deepseek-flash/)
  expect((await $.command.run({ command: 'connect', args: 'forget deepseek' })).text).toMatch(/Deleted/)
  expect((await $.command.run({ command: 'connect', args: 'deepseek sk-abc' })).text).toMatch(/looks like a key/)
  expect(calls).toEqual(['use DeepSeek deepseek-flash', 'forget deepseek']); expect(passed).toBe(0)
  await $.command.run({ command: 'connect', args: 'the cheapest gemini model' }); expect(passed).toBe(1)
})

test('a long model list: every model can be reached page by page, and search looks at all of them', async ($, on) => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `m-${i}`, name: i === 25 ? 'GPT Astra' : `Model ${i}`, free: false, ctx: 1 }))
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); return { value: { exitCode: 0, stdout: a === 'json providers' ? JSON.stringify(PROVIDERS) : a.startsWith('json models') ? JSON.stringify({ provider: 'DeepSeek', def: 'm-0', hasKey: true, rows }) : '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined })); on('ui.log', () => ({ value: undefined }))
  await $.command.run({ command: 'connect' }); const ui = await $.ui.mount(PANE('terminal')); await ui.press({ key: 'p:DeepSeek' })
  expect(await ui.find({ type: 'Button', key: 'm:m-25' })).toBeUndefined(); expect(await ui.find({ type: 'Text', text: /18 more models/ })).toBeTruthy()
  await ui.press({ key: 'm:more' }); await ui.press({ key: 'm:more' }); expect(await ui.find({ type: 'Button', key: 'm:m-25' })).toBeTruthy()
  await ui.press({ key: 'm:more' }); expect(await ui.find({ type: 'Button', key: 'm:m-0' })).toBeTruthy()
  await ui.input({ key: 'msearch', text: 'astra', kind: 'change' }); expect(await ui.find({ type: 'Button', key: 'm:m-25' })).toBeTruthy(); expect(await ui.find({ type: 'Button', key: 'm:more' })).toBeUndefined()
  await ui.unmount()
})

test('on a phone-width screen the line above the prompt is stacked, one short text per line; a wide one keeps a single row', async ($, on) => {
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ name: 'OpenAI (GPT)', model: 'gpt-6.3-astra', own: false, spent: '$0.05', update: '0.9.9' }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.command.run({ command: 'connect', args: 'claude' })
  const band = (bodyColumns: number) => $.ui.mount({ plugin: 'connect', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns } } as any)
  let ui = await band(40)
  expect((await ui.find({ type: 'Box' }))?.props?.flexDirection).toBe('column')
  for (const text of [/^● gpt-6\.3-astra · \$0\.05 today$/, /^OpenAI \(GPT\) · \/connect claude$/, /^New 0\.9\.9: \/connect update$/]) { const t = await ui.find({ type: 'Text', text }); expect(t?.props?.wrap).toBe('truncate-end'); expect(String(t?.text).length <= 40).toBe(true) }
  await ui.unmount(); ui = await band(140)
  expect((await ui.find({ type: 'Box' }))?.props?.flexDirection).toBeUndefined(); expect(await ui.find({ type: 'Text', text: /to go back/ })).toBeTruthy()
  await ui.unmount()
})

test('below the models: change the API key (typed only into the key field) and delete it after a second press', async ($, on) => {
  const calls: { a: string; stdin?: string }[] = []
  on('process.run', (_, e: any) => { const a = e.argv.slice(2).join(' '); if (!a.startsWith('json')) calls.push({ a, stdin: e.init?.stdin }); return { value: { exitCode: 0, stdout: a === 'json providers' ? JSON.stringify(PROVIDERS) : a.startsWith('json models') ? JSON.stringify({ ...MODELS, provider: 'DeepSeek' }) : a.startsWith('forget') ? 'Deleted the DeepSeek key. More text.' : '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } })
  on('ui.open', () => ({ value: { isPlaced: true } })); on('ui.focus', () => ({ value: undefined })); on('ui.close', () => ({ value: undefined })); on('ui.log', () => ({ value: undefined }))
  await $.command.run({ command: 'connect' }); const ui = await $.ui.mount(PANE('terminal')); await ui.press({ key: 'p:DeepSeek' })
  await ui.press({ key: 'k:change' }); expect(await ui.find({ type: 'Text', text: /replaces the saved one/ })).toBeTruthy()
  await ui.input({ key: 'apikey', text: KEY }); expect(calls).toEqual([{ a: 'key DeepSeek', stdin: `${KEY}\n` }]); expect(await ui.find({ type: 'Button', key: 'm:gemini-pro-latest' })).toBeTruthy()
  await ui.press({ key: 'k:delete' }); expect(calls.length).toBe(1); expect(await ui.find({ type: 'Text', text: /Press again/ })).toBeTruthy()
  await ui.press({ key: 'k:delete' }); expect(calls[1].a).toBe('forget DeepSeek'); expect(await ui.find({ type: 'Text', text: /^Deleted the DeepSeek key\.$/ })).toBeTruthy()
  await ui.unmount()
})
