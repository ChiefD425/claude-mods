import { expect, test } from 'claude-code/testing'
import { addUsage, costUsd, emptyUsage, formatReceipt } from './receipt'

const usage = {
  input_tokens: 10_000,
  output_tokens: 2_000,
  cache_read_input_tokens: 100_000,
  cache_creation_input_tokens: 20_000,
}

test('costUsd prices all four token kinds', () => {
  // sonnet: 0.02 + 0.02 + 0.01 + 0.05
  expect(Number(costUsd(usage, 'claude-sonnet-5-5')!.toFixed(6))).toBe(0.1)
  // fable: 0.08 + 0.08 + 0.02 + 0.20
  expect(Number(costUsd(usage, 'claude-fable-5-2')!.toFixed(6))).toBe(0.38)
  expect(costUsd(usage, 'gpt-x')).toBeNull()
})

test('addUsage sums and ignores null', () => {
  expect(addUsage(emptyUsage(), usage)).toEqual(usage)
  expect(addUsage(usage, null)).toEqual(usage)
  expect(addUsage(usage, usage).output_tokens).toBe(4_000)
})

test('a cheaper agent reports savings against the main thread model', () => {
  const line = formatReceipt({
    label: 'Review the guard',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    usage,
    rootModel: 'claude-fable-5-2',
    rootEffort: 'high',
  })
  expect(line).toBe(
    'agent receipt · Review the guard · sonnet-5-5 medium · 132.0k tok ' +
      '(in 10.0k, cache 100.0k read + 20.0k write, out 2.0k) · $0.100 · ' +
      'same tokens on fable-5-2 high: ≈$0.380 → saved ≈$0.280 (74%)',
  )
})

test('a pricier agent reports the extra cost', () => {
  const line = formatReceipt({
    label: 'Audit',
    model: 'claude-opus-5-5',
    effort: 'high',
    usage,
    rootModel: 'claude-sonnet-5-5',
    rootEffort: 'medium',
  })
  expect(line).toContain('· $0.200 · same tokens on sonnet-5-5 medium: ≈$0.100 → extra ≈$0.100 (100%)')
})

test('same model, unpriced model and unknown main model', () => {
  const base = { label: 'x', effort: '', usage, rootEffort: '' }
  expect(formatReceipt({ ...base, model: 'claude-sonnet-5-5', rootModel: 'claude-sonnet-5-5' })).toContain(
    '· $0.100 · same model as the main thread, no difference',
  )
  expect(formatReceipt({ ...base, model: 'gpt-x', rootModel: 'claude-sonnet-5-5' })).toContain(
    '· cost n/a (unpriced model)',
  )
  expect(formatReceipt({ ...base, model: 'claude-sonnet-5-5', rootModel: '' }).endsWith('· $0.100')).toBe(true)
})
