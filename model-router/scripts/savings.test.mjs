import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = join(dirname(fileURLToPath(import.meta.url)), 'savings.mjs')
const run = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mr-savings-'))
  const rows = [
    { t: '2026-12-01T10:00:00.000Z', turn: 'x', tier: 'hard' },
    { kind: 'agent', t: '2026-12-01T10:05:00.000Z', model: 'claude-haiku-5-5', cost: 0.01, rootModel: 'claude-sonnet-5-5', rootCost: 0.08 },
    { kind: 'agent', t: '2026-12-02T10:05:00.000Z', model: 'claude-sonnet-5-5', cost: 0.2, rootModel: 'claude-haiku-5-5', rootCost: 0.05 },
    { kind: 'agent', t: '2026-12-02T11:00:00.000Z', model: 'claude-sonnet-5-5', cost: 0.3, rootModel: 'claude-sonnet-5-5', rootCost: 0.3 },
    { kind: 'agent', t: '2026-12-03T10:00:00.000Z', model: 'claude-haiku-5-5', cost: null, rootModel: null, rootCost: null },
    { kind: 'agent', t: '2026-12-03T11:00:00.000Z', model: 'claude-haiku-5-5', cost: 0.02 },
  ]
  writeFileSync(join(dir, 'a.jsonl'), rows.slice(0, 3).map(r => JSON.stringify(r)).join('\n') + '\nnot json\n')
  writeFileSync(join(dir, 'b.jsonl'), rows.slice(3).map(r => JSON.stringify(r)).join('\n') + '\n')
  writeFileSync(join(dir, 'notes.txt'), 'ignored')
  return dir
}

test('sums saved and extra over comparable agent rows', () => {
  const s = JSON.parse(run('--dir', fixture(), '--json'))
  assert.deepEqual(s, {
    agents: 5, priced: 4, comparable: 2, ownCost: 0.53, comparedOwn: 0.21, comparedRoot: 0.13,
    saved: 0.07, extra: 0.15, net: -0.08, models: { 'haiku-5-5': 3, 'sonnet-5-5': 2 },
  })
})

test('--since drops older rows', () => {
  const s = JSON.parse(run('--dir', fixture(), '--since', '2026-12-02', '--json'))
  assert.equal(s.agents, 4)
  assert.equal(s.comparable, 1)
  assert.equal(s.saved, 0)
  assert.equal(s.extra, 0.15)
  assert.equal(s.net, -0.15)
})

test('text report', () => {
  const text = run('--dir', fixture())
  assert.ok(text.includes('Agent runs: 5 (2 compared with the main model)'), text)
  assert.ok(text.includes('Saved: $0.07, extra: $0.15, net: -$0.08'), text)
  assert.ok(text.includes('Models: haiku-5-5 3, sonnet-5-5 2'), text)
})

test('a missing folder reports zero agent runs', () => {
  const text = run('--dir', join(tmpdir(), 'mr-savings-does-not-exist'))
  assert.ok(text.includes('Agent runs: 0 (0 compared with the main model)'), text)
  assert.ok(text.includes('Models: none'), text)
})
