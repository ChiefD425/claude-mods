export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

// USD per million tokens.
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number }

// shortcut: each family is priced at its current generation (list prices of 2026-11-03), so an older model of the
// family is off by its price gap. Haiku cache read is assumed 0.05x input; cache write is 1.25x input everywhere.
// Update when prices change; an unmatched model prints no dollars.
const PRICES: Array<[RegExp, Price]> = [
  [/fable|mythos/i, { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 }],
  [/opus/i, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  [/sonnet/i, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  [/haiku/i, { input: 0.1, output: 0.5, cacheRead: 0.005, cacheWrite: 0.125 }],
]

export const priceFor = (model: string): Price | null => PRICES.find(([re]) => re.test(model))?.[1] ?? null

export const emptyUsage = (): Usage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
})

export function addUsage(a: Usage, b: Usage | null | undefined): Usage {
  if (!b) return a
  return {
    input_tokens: a.input_tokens + (b.input_tokens || 0),
    output_tokens: a.output_tokens + (b.output_tokens || 0),
    cache_read_input_tokens: a.cache_read_input_tokens + (b.cache_read_input_tokens || 0),
    cache_creation_input_tokens: a.cache_creation_input_tokens + (b.cache_creation_input_tokens || 0),
  }
}

export const totalTokens = (u: Usage) =>
  u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens

export function costUsd(u: Usage, model: string): number | null {
  const p = priceFor(model)
  if (!p) return null
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      u.cache_read_input_tokens * p.cacheRead +
      u.cache_creation_input_tokens * p.cacheWrite) /
    1_000_000
  )
}

export type Receipt = {
  label: string
  model: string
  effort: string
  usage: Usage
  rootModel: string
  rootEffort: string
}

const k = (n: number) => `${(n / 1000).toFixed(1)}k`
const short = (m: string) => m.replace(/^claude-/, '')
const usd = (n: number) => `$${n.toFixed(3)}`

// One line. The comparison prices the agent's own tokens at the main thread's model: an estimate, since the main
// thread would not have spent the same tokens.
export function formatReceipt(r: Receipt): string {
  const u = r.usage
  const head =
    `agent receipt · ${r.label} · ${short(r.model)}${r.effort ? ` ${r.effort}` : ''} · ${k(totalTokens(u))} tok ` +
    `(in ${k(u.input_tokens)}, cache ${k(u.cache_read_input_tokens)} read + ${k(u.cache_creation_input_tokens)} write, ` +
    `out ${k(u.output_tokens)})`
  const own = costUsd(u, r.model)
  if (own === null) return `${head} · cost n/a (unpriced model)`
  const tail = ` · ${usd(own)}`
  if (!r.rootModel) return `${head}${tail}`
  if (short(r.rootModel) === short(r.model)) return `${head}${tail} · same model as the main thread, no difference`
  const root = costUsd(u, r.rootModel)
  if (root === null || root === 0) return `${head}${tail}`
  const diff = root - own
  const word = diff >= 0 ? 'saved' : 'extra'
  return (
    `${head}${tail} · same tokens on ${short(r.rootModel)}${r.rootEffort ? ` ${r.rootEffort}` : ''}: ` +
    `≈${usd(root)} → ${word} ≈${usd(Math.abs(diff))} (${Math.round((Math.abs(diff) / root) * 100)}%)`
  )
}
