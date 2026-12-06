import { expect, test } from 'claude-code/testing'
import { capLog, decide, decisionLine, type Tier } from './classify'

type Case = [text: string, label: string | undefined, expected: Tier]

const LONG = `rename the helper ${'a'.repeat(300)}`

// What the guard layer must do once the classifier has spoken. Add real prompts here as they turn up.
const CASES: Case[] = [
  // a high-stakes keyword wins over any label
  ['review the security of the login flow', 'ordinary', 'hard'],
  ['migrate the users table to the new schema', 'ordinary', 'hard'],
  ['why is prod returning 500s', undefined, 'hard'],
  ['rename the auth helper to authenticate', 'mechanical', 'hard'],
  ['find the root cause of the flaky checkout test', 'ordinary', 'hard'],
  ['is this a race condition?', 'ordinary', 'hard'],
  ['rotate the credentials in the deploy script', 'mechanical', 'hard'],
  ['force-push the branch', 'mechanical', 'hard'],
  ['drop table sessions', 'ordinary', 'hard'],
  // confirmed mechanical: label and shape agree
  ['rename getUser to fetchUser in utils.ts', 'mechanical', 'mechanical'],
  ['fix the typo in the README', 'mechanical', 'mechanical'],
  ['run the tests', 'mechanical', 'mechanical'],
  ['git status', 'mechanical', 'mechanical'],
  ['bump the version to 1.2.3', 'mechanical', 'mechanical'],
  ['add a comment above the retry loop', 'mechanical', 'mechanical'],
  // the label says mechanical but the shape does not confirm: never move down
  [LONG, 'mechanical', 'ordinary'],
  ['rename the helper\nand then\nupdate the callers\nand the docs', 'mechanical', 'ordinary'],
  ['explain how the retry loop works', 'mechanical', 'ordinary'],
  // the label alone decides when no keyword or shape applies
  ['add a retry to the fetch helper', 'ordinary', 'ordinary'],
  ['rename getUser to fetchUser', 'ordinary', 'ordinary'],
  ['untangle why the sync job double-counts invoices', 'hard', 'hard'],
  // no usable label: stay at the baseline
  ['rename getUser to fetchUser', undefined, 'ordinary'],
  ['add a retry to the fetch helper', undefined, 'ordinary'],
  ['add a retry to the fetch helper', 'banana', 'ordinary'],
  // whole-word matching: near misses are not keywords
  ['update the authors page', 'ordinary', 'ordinary'],
  ['fix the product card layout', 'ordinary', 'ordinary'],
]

test('decide() matches the golden cases', () => {
  const wrong = CASES.map(([text, label, want]) => ({ text: text.slice(0, 60), label, want, got: decide(text, label).tier })).filter(
    r => r.got !== r.want,
  )
  expect(wrong).toEqual([])
})

test('a keyword wins over every label', () => {
  for (const label of ['mechanical', 'ordinary', 'hard', undefined]) {
    expect(decide('rename the auth helper', label).tier).toBe('hard')
  }
})

test('decisionLine is one JSON line and carries no prompt text', () => {
  const line = decisionLine({
    t: '2026-12-07T00:00:00.000Z',
    turn: 't1',
    cwd: '/w',
    tier: 'hard',
    why: 'high-stakes keyword',
    label: null,
    keyword: true,
    shape: false,
    len: 38,
    model: null,
    effort: 'high',
    switching: false,
  })
  expect(line.endsWith('\n')).toBe(true)
  expect(line.trim().split('\n')).toHaveLength(1)
  expect(Object.keys(JSON.parse(line))).not.toContain('text')
})

test('capLog keeps small logs and trims big ones on a line boundary', () => {
  expect(capLog('a\n')).toBe('a\n')
  const big = `${'x'.repeat(99)}\n`.repeat(3000)
  const out = capLog(big)
  expect(out.length).toBeLessThanOrEqual(200_000)
  expect(out.endsWith('\n')).toBe(true)
  expect(out.split('\n').every(l => l === '' || l === 'x'.repeat(99))).toBe(true)
})
