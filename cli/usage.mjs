// usage — tokens and estimated cost per day, provider and model. Written by the router after each answer, read by /connect usage and the band.
// Only numbers are stored, never any content. Prices are the catalogue's list prices (USD per million tokens), so the cost is an estimate.
import fs from 'node:fs';
const KEEP_DAYS = 31;
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const save = (f, o) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(t, f); };
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// u: { in: uncached input, cr: cache read, cw: cache write, out }
export function costOf(price, u) {
  if (!price || price.input === undefined) return null;
  const total = u.in + u.cr + u.cw;
  const tier = (price.tiers || []).filter((t) => t.tier?.type === 'context' && total > t.tier.size).sort((a, b) => b.tier.size - a.tier.size)[0];
  const p = tier || price; const read_ = p.cache_read ?? p.input, write_ = p.cache_write ?? p.input;
  return (u.in * p.input + u.cr * read_ + u.cw * write_ + u.out * (p.output || 0)) / 1e6;
}
export function add(file, { name, model, u, price }) {
  if (!file || !(u.in + u.cr + u.cw + u.out)) return;
  const d = read(file); d.days ??= {}; const day = (d.days[today()] ??= {}); const k = `${name}\t${model}`;
  const r = (day[k] ??= { n: 0, in: 0, cr: 0, cw: 0, out: 0, cost: 0, priced: true }); const c = costOf(price, u);
  r.n++; for (const x of ['in', 'cr', 'cw', 'out']) r[x] += u[x]; if (c === null) r.priced = false; else r.cost += c;
  const days = Object.keys(d.days).sort(); while (days.length > KEEP_DAYS) delete d.days[days.shift()];
  save(file, d);
}
export function setLimits(file, limits) { if (!file) return; const d = read(file); d.limits = { ...limits, at: Date.now() }; save(file, d); }
export const load = read;
export const money = (n) => (n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? '<$0.01' : '$0');
export function spentToday(file, name) { let c = 0; for (const [k, r] of Object.entries(read(file).days?.[today()] || {})) if (!name || k.startsWith(`${name}\t`)) c += r.cost; return c; }

// Reads the usage out of an Anthropic-format answer while it streams past, without changing it.
export function tap(json) {
  const u = { in: 0, cr: 0, cw: 0, out: 0 }; let buf = ''; const dec = new TextDecoder();
  const take = (x) => { if (!x) return; if (x.input_tokens) u.in = x.input_tokens; if (x.cache_read_input_tokens) u.cr = x.cache_read_input_tokens; if (x.cache_creation_input_tokens) u.cw = x.cache_creation_input_tokens; if (x.output_tokens) u.out = x.output_tokens; };
  const line = (l) => { if (!l.startsWith('data:') || !l.includes('"usage"')) return; try { const j = JSON.parse(l.slice(5)); take(j.message?.usage); take(j.usage); } catch { /* partial */ } };
  return {
    feed(c) { buf += dec.decode(c, { stream: true }); if (json) { if (buf.length > 2e7) buf = ''; return; } let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } },
    end() { if (json) { try { take(JSON.parse(buf).usage); } catch { /* not a message */ } } else if (buf) line(buf.trim()); return u; },
  };
}
