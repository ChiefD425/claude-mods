import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
let dir = join(homedir(), '.claude', 'mods', 'model-router')
let since = null
let asJson = false

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir' && i + 1 < args.length) dir = args[++i]
  else if (args[i] === '--since' && i + 1 < args.length) since = args[++i]
  else if (args[i] === '--json') asJson = true
}

const short = m => m.replace(/^claude-/, '')
const isNum = x => typeof x === 'number' && Number.isFinite(x)
const round = x => Math.round(x * 10000) / 10000
const usd = x => `${x < 0 ? '-' : ''}$${Math.abs(x).toFixed(2)}`

function loadRows(logDir) {
  let files
  try {
    files = readdirSync(logDir).filter(f => f.endsWith('.jsonl'))
  } catch {
    return []
  }
  const rows = []
  for (const file of files) {
    let text
    try {
      text = readFileSync(join(logDir, file), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (!row || typeof row !== 'object' || row.kind !== 'agent') continue
      if (since && (typeof row.t !== 'string' || row.t.slice(0, 10) < since)) continue
      rows.push(row)
    }
  }
  return rows
}

const rows = loadRows(dir)
let priced = 0
let comparable = 0
let ownCost = 0
let comparedOwn = 0
let comparedRoot = 0
let saved = 0
let extra = 0
const models = {}

for (const r of rows) {
  const modelKey = typeof r.model === 'string' && r.model ? short(r.model) : 'unknown'
  models[modelKey] = (models[modelKey] || 0) + 1

  if (isNum(r.cost)) {
    priced++
    ownCost += r.cost
    if (
      isNum(r.rootCost) &&
      typeof r.rootModel === 'string' &&
      r.rootModel.length > 0 &&
      short(r.rootModel) !== (typeof r.model === 'string' ? short(r.model) : '')
    ) {
      comparable++
      comparedOwn += r.cost
      comparedRoot += r.rootCost
      const diff = r.rootCost - r.cost
      if (diff > 0) saved += diff
      else if (diff < 0) extra += -diff
    }
  }
}

const totals = {
  agents: rows.length,
  priced,
  comparable,
  ownCost: round(ownCost),
  comparedOwn: round(comparedOwn),
  comparedRoot: round(comparedRoot),
  saved: round(saved),
  extra: round(extra),
  net: round(saved - extra),
  models,
}

if (asJson) {
  console.log(JSON.stringify(totals))
} else {
  const modelList = Object.entries(models)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, count]) => `${name} ${count}`)
    .join(', ') || 'none'

  console.log([
    `Agent runs: ${totals.agents} (${totals.comparable} compared with the main model)`,
    `Own cost: ${usd(totals.ownCost)}`,
    `Compared runs: ${usd(totals.comparedOwn)} on the agent model, ${usd(totals.comparedRoot)} on the main model`,
    `Saved: ${usd(totals.saved)}, extra: ${usd(totals.extra)}, net: ${usd(totals.net)}`,
    `Models: ${modelList}`,
  ].join('\n'))
}
