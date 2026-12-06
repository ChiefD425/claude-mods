import { expect, test } from 'claude-code/testing'
import {
  asUsed,
  formatReset,
  isQuotaProcess,
  parseQuota,
  quotaColor,
  shouldPollQuota,
  weeklyQuotaColor,
} from './quota'

test('parseQuota parses full multi-model output with tab separation', () => {
  const sample = [
    'Gemini Models\tWeekly Limit Remaining\t75%\t2026-10-24T13:00:39Z',
    'Gemini Models\tFive Hour Limit Remaining\t82%\t2026-10-19T01:21:06Z',
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-10-25T14:36:12Z',
    'Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-10-19T05:06:49Z',
    'Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t51%\t2026-10-24T14:09:54Z',
  ].join('\n')

  const parsed = parseQuota(sample)
  expect(parsed).not.toBe(null)
  expect(parsed?.gemini.fiveHour?.pct).toBe(82)
  expect(parsed?.gemini.fiveHour?.resetAtMs).toBe(Date.parse('2026-10-19T01:21:06Z'))
  expect(parsed?.gemini.weekly?.pct).toBe(75)
  expect(parsed?.gemini.weekly?.resetAtMs).toBe(Date.parse('2026-10-24T13:00:39Z'))
  expect(parsed?.argon.weekly?.pct).toBe(51)
  expect(parsed?.argon.weekly?.resetAtMs).toBe(Date.parse('2026-10-24T14:09:54Z'))
  expect(parsed?.argon.fiveHour).toBe(null)
})

test('Argon does not overwrite Gemini weekly', () => {
  const sample = [
    'Gemini Models\tWeekly Limit Remaining\t75%\t2026-10-24T13:00:39Z',
    'Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t51%\t2026-10-24T14:09:54Z',
  ].join('\n')

  const parsed = parseQuota(sample)
  expect(parsed).not.toBe(null)
  expect(parsed?.gemini.weekly?.pct).toBe(75)
  expect(parsed?.argon.weekly?.pct).toBe(51)
})

test('Claude/GPT rows ignored', () => {
  const sample = [
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-10-25T14:36:12Z',
    'Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-10-19T05:06:49Z',
  ].join('\n')

  expect(parseQuota(sample)).toBe(null)
})

test('parseQuota ignores noise and returns null on empty or garbage input', () => {
  const noise = ['tokens used: 0', 'agy usage: input=0 output=0', ''].join('\n')
  expect(parseQuota(noise)).toBe(null)
  expect(parseQuota('')).toBe(null)
  expect(parseQuota('not a valid quota line')).toBe(null)
})

test('parseQuota handles single weekly window with remaining windows null', () => {
  const sample = 'Gemini Models\tWeekly Limit Remaining\t32%\t2026-10-16T22:45:36Z'
  const parsed = parseQuota(sample)
  expect(parsed).not.toBe(null)
  expect(parsed?.gemini.weekly?.pct).toBe(32)
  expect(parsed?.gemini.weekly?.resetAtMs).toBe(Date.parse('2026-10-16T22:45:36Z'))
  expect(parsed?.gemini.fiveHour).toBe(null)
  expect(parsed?.argon.fiveHour).toBe(null)
  expect(parsed?.argon.weekly).toBe(null)
})

test('parseQuota clamps percentages and skips non-numeric lines', () => {
  const high = 'Gemini Models\tWeekly Limit Remaining\t150%\t2026-10-16T22:45:36Z'
  expect(parseQuota(high)?.gemini.weekly?.pct).toBe(100)

  const low = 'Gemini Models\tWeekly Limit Remaining\t-5%\t2026-10-16T22:45:36Z'
  expect(parseQuota(low)?.gemini.weekly?.pct).toBe(0)

  const nonNumeric = 'Gemini Models\tWeekly Limit Remaining\tinvalid%\t2026-10-16T22:45:36Z'
  expect(parseQuota(nonNumeric)).toBe(null)
})

test('quotaColor maps percentage levels to threshold colors', () => {
  expect(quotaColor(9.9)).toBe('red')
  expect(quotaColor(10)).toBe('yellow')
  expect(quotaColor(29.9)).toBe('yellow')
  expect(quotaColor(30)).toBe('green')
  expect(quotaColor(100)).toBe('green')
})

test('formatReset handles Pacific daylight time offsets', () => {
  const now = Date.parse('2026-10-13T02:30:00Z')
  expect(formatReset(Date.parse('2026-10-13T03:12:06Z'), now)).toBe('8:12pm')
  expect(formatReset(Date.parse('2026-10-13T07:44:38Z'), now)).toBe('tomorrow 12:44am')
  expect(formatReset(Date.parse('2026-10-16T22:45:36Z'), now)).toBe('Fri 3:45pm')
  expect(formatReset(Date.parse('2026-10-18T14:36:12Z'), now)).toBe('Sun 7:36am')
  expect(formatReset(Date.parse('2026-10-25T20:00:00Z'), now)).toBe('Oct 25 1:00pm')
  expect(formatReset(now - 1, now)).toBe('now')
  expect(formatReset(null, now)).toBe('')
})

test('formatReset handles winter standard time in Pacific timezone', () => {
  const now = Date.parse('2026-12-01T20:00:00Z')
  expect(formatReset(Date.parse('2026-12-02T08:05:00Z'), now)).toBe('tomorrow 12:05am')
  expect(formatReset(Date.parse('2026-12-01T23:30:00Z'), now)).toBe('3:30pm')
})

test('shouldPollQuota respects flight state and 60 second interval', () => {
  expect(shouldPollQuota(0, 100000, true)).toBe(false)
  expect(shouldPollQuota(0, 60000, false)).toBe(true)
  expect(shouldPollQuota(0, 59999, false)).toBe(false)
})

test('isQuotaProcess identifies command patterns matching quota requests', () => {
  expect(
    isQuotaProcess('/home/user/.local/bin/agy --print-timeout 20m --print /quota')
  ).toBe(true)
  expect(
    isQuotaProcess('agy --print-timeout 20m --print @/tmp/spec.md')
  ).toBe(false)
  expect(
    isQuotaProcess('node /x/agy-print.js --print /quota')
  ).toBe(true)
})

test('weeklyQuotaColor colors by pace against the elapsed week', () => {
  const now = Date.parse('2026-11-18T12:00:00Z')
  const day = 24 * 60 * 60 * 1000
  const win = (pct: number, daysLeft: number | null) => ({
    pct,
    resetAtMs: daysLeft === null ? null : now + daysLeft * day,
  })
  // 72% used with 5 of 7 days left (day 2): red. Same 72% with 12h left (day 7): green.
  expect(weeklyQuotaColor(win(72, 5), now, true)).toBe('red')
  expect(weeklyQuotaColor(win(72, 0.5), now, true)).toBe('green')
  // 3 days left = 57.1% elapsed
  expect(weeklyQuotaColor(win(50, 3), now, true)).toBe('green')
  expect(weeklyQuotaColor(win(65, 3), now, true)).toBe('yellow')
  expect(weeklyQuotaColor(win(80, 3), now, true)).toBe('red')
  // up to 5 points ahead of pace stays green, including just after a reset
  expect(weeklyQuotaColor(win(62, 3), now, true)).toBe('green')
  expect(weeklyQuotaColor(win(63, 3), now, true)).toBe('yellow')
  expect(weeklyQuotaColor(win(3, 6.95), now, true)).toBe('green')
  // fully used is red even late in the week
  expect(weeklyQuotaColor(win(100, 0.1), now, true)).toBe('red')
  // reset already passed: week fully elapsed
  expect(weeklyQuotaColor(win(90, -1), now, true)).toBe('green')
  // remaining-mode (Gemini card): 28% remaining = 72% used, 5 days left
  expect(weeklyQuotaColor(win(28, 5), now, false)).toBe('red')
  // unknown reset falls back to the absolute thresholds: 72% used = 28% remaining = yellow
  expect(weeklyQuotaColor(win(72, null), now, true)).toBe('yellow')
})

test('asUsed flips remaining to used and keeps reset times', () => {
  expect(asUsed(null)).toBe(null)
  expect(asUsed({ fiveHour: { pct: 82.4, resetAtMs: 5 }, weekly: null })).toEqual({ fiveHour: { pct: 18, resetAtMs: 5 }, weekly: null })
})
