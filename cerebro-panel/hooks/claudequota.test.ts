import { expect, test } from 'claude-code/testing'
import { claudeQuotaFrom, quotaColor } from './quota'

test('claudeQuotaFrom keeps percent used', () => {
  const q = claudeQuotaFrom([
    { kind: 'five_hour', percentUsed: 30, resetsAt: '2026-10-22T21:20:00-07:00' },
    { kind: 'seven_day', percentUsed: 91.5, resetsAt: '2026-10-24T00:00:00-07:00' },
    { kind: 'spend_limit', percentUsed: 5 },
  ])
  expect(q).toEqual({
    fiveHour: { pct: 30, resetAtMs: Date.parse('2026-10-22T21:20:00-07:00') },
    weekly: { pct: 92, resetAtMs: Date.parse('2026-10-24T00:00:00-07:00') },
  })
})

test('claudeQuotaFrom handles missing windows and bad input', () => {
  expect(claudeQuotaFrom([])).toBe(null)
  expect(claudeQuotaFrom(null)).toBe(null)
  expect(claudeQuotaFrom([{ kind: 'spend_limit', percentUsed: 5 }])).toBe(null)
  expect(claudeQuotaFrom([{ kind: 'five_hour', percentUsed: 120 }])).toEqual({ fiveHour: { pct: 100, resetAtMs: null }, weekly: null })
  expect(claudeQuotaFrom([{ kind: 'seven_day', percentUsed: 10, resetsAt: 'not a date' }])).toEqual({ fiveHour: null, weekly: { pct: 10, resetAtMs: null } })
})

test('quotaColor inverts thresholds when used is true', () => {
  expect(quotaColor(12, true)).toBe('green')
  expect(quotaColor(70, true)).toBe('green')
  expect(quotaColor(70.1, true)).toBe('yellow')
  expect(quotaColor(90, true)).toBe('yellow')
  expect(quotaColor(90.1, true)).toBe('red')
})
