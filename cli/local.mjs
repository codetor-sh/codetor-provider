// local — model servers on this computer (Ollama, LM Studio): found by asking their usual address, no key needed.
const env = (n) => process.env[n] || '';
function ollamaBase() { // OLLAMA_HOST may be "0.0.0.0", "host:port" or a full address
  let h = env('OLLAMA_HOST').trim(); if (!h) return 'http://127.0.0.1:11434'; if (!/^https?:\/\//.test(h)) h = `http://${h}`;
  try { const u = new URL(h); if (u.hostname === '0.0.0.0') u.hostname = '127.0.0.1'; if (!u.port && u.protocol === 'http:') u.port = '11434'; return u.origin; } catch { return 'http://127.0.0.1:11434'; }
}
export const BASES = { ollama: ollamaBase, lmstudio: () => env('CONNECT_LMSTUDIO') || 'http://127.0.0.1:1234' };
const get = async (url, ms, body) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(ms), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }); return r.ok ? await r.json() : null; } catch { return null; } };

export async function running() { // which servers answer right now
  const [o, l] = await Promise.all([get(`${BASES.ollama()}/api/version`, 500), get(`${BASES.lmstudio()}/v1/models`, 500)]);
  return new Set([o?.version && 'ollama', Array.isArray(l?.data) && 'lmstudio'].filter(Boolean));
}
export async function localModels(id) {
  const base = BASES[id]();
  if (id === 'ollama') {
    const t = await get(`${base}/api/tags`, 4000); if (!t) throw new Error('Ollama is not running. Start it and try again.');
    const rows = await Promise.all((t.models || []).map(async (m) => {
      const s = await get(`${base}/api/show`, 4000, { model: m.model || m.name }); const caps = s?.capabilities;
      const ctx = Object.entries(s?.model_info || {}).find(([k]) => k.endsWith('.context_length'))?.[1] || 0;
      return { id: m.model || m.name, name: m.name, free: true, ctx, efforts: [], tools: !caps || caps.includes('tools') };
    }));
    return rows.filter((m) => m.tools);
  }
  const rich = await get(`${base}/api/v1/models`, 4000);
  if (Array.isArray(rich?.models)) return rich.models.filter((m) => m.type === 'llm' && m.capabilities?.trained_for_tool_use !== false).map((m) => ({ id: m.key, name: m.display_name || m.key, free: true, ctx: m.loaded_instances?.[0]?.config?.context_length || m.max_context_length || 0, efforts: [] }));
  const l = await get(`${base}/v1/models`, 4000); if (!l) throw new Error('LM Studio is not running. Start its local server and try again.');
  return (l.data || []).filter((m) => !/embed/i.test(m.id)).map((m) => ({ id: m.id, name: m.id, free: true, ctx: 0, efforts: [] }));
}
// Ollama cuts long prompts silently at the context it loaded the model with; Claude Code's instructions alone need far more than its small default.
export async function loadedContext(id, model) {
  if (id !== 'ollama') return 0;
  const p = await get(`${BASES.ollama()}/api/ps`, 3000); return p?.models?.find((m) => m.model === model || m.name === model)?.context_length || 0;
}
