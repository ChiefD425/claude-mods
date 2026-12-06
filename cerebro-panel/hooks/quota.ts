export type QuotaWindow = { pct: number; resetAtMs: number | null }
export type QuotaFamily = { fiveHour: QuotaWindow | null; weekly: QuotaWindow | null }
export type Quota = { gemini: QuotaFamily; argon: QuotaFamily }

export const QUOTA_COMMAND = ['agy', '--print-timeout', '20m', '--print', '/quota']
export const QUOTA_POLL_MS = 60000

export function parseQuota(text: string): Quota | null {
  const lines = text.split(/\r?\n/)
  let recognized = false
  let geminiFiveHour: QuotaWindow | null = null
  let geminiWeekly: QuotaWindow | null = null
  let argonFiveHour: QuotaWindow | null = null
  let argonWeekly: QuotaWindow | null = null

  for (const rawLine of lines) {
    const cols = rawLine.split('\t')
    if (cols.length < 3) continue

    const col0 = cols[0] ?? ''
    let fam: 'gemini' | 'argon' | null = null
    if (/argon/i.test(col0)) {
      fam = 'argon'
    } else if (/gemini/i.test(col0)) {
      fam = 'gemini'
    } else {
      continue
    }

    const col1 = cols[1] ?? ''
    let win: 'fiveHour' | 'weekly' | null = null
    if (/five\s*hour/i.test(col1)) {
      win = 'fiveHour'
    } else if (/week/i.test(col1)) {
      win = 'weekly'
    } else {
      continue
    }

    const col2 = cols[2] ?? ''
    const cleanedPct = col2.trim().replace(/%$/, '').trim()
    const rawVal = parseFloat(cleanedPct)
    if (Number.isNaN(rawVal)) continue
    const pct = Math.min(100, Math.max(0, rawVal))

    const col3 = cols[3]?.trim()
    const resetParsed = col3 ? Date.parse(col3) : NaN
    const resetAtMs = Number.isNaN(resetParsed) ? null : resetParsed

    const windowData: QuotaWindow = { pct, resetAtMs }
    recognized = true

    if (fam === 'gemini') {
      if (win === 'fiveHour') geminiFiveHour = windowData
      else geminiWeekly = windowData
    } else {
      if (win === 'fiveHour') argonFiveHour = windowData
      else argonWeekly = windowData
    }
  }

  if (!recognized) return null

  return {
    gemini: { fiveHour: geminiFiveHour, weekly: geminiWeekly },
    argon: { fiveHour: argonFiveHour, weekly: argonWeekly },
  }
}

export function quotaColor(pct: number, used = false): 'red' | 'yellow' | 'green' {
  const remaining = used ? 100 - pct : pct
  if (remaining < 10) return 'red'
  if (remaining < 30) return 'yellow'
  return 'green'
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

// Weekly window: color by pace (percent used minus percent of the week elapsed), not absolute level.
export function weeklyQuotaColor(win: QuotaWindow, nowMs: number, used = false): 'red' | 'yellow' | 'green' {
  if (win.resetAtMs === null) {
    return quotaColor(win.pct, used)
  }
  const usedPct = used ? win.pct : 100 - win.pct
  if (usedPct >= 100) {
    return 'red'
  }
  const elapsedPct = Math.min(100, Math.max(0, (1 - (win.resetAtMs - nowMs) / WEEK_MS) * 100))
  const ahead = usedPct - elapsedPct
  // 5 points of leeway, so a few percent used just after a reset is not a warning.
  if (ahead <= 5) {
    return 'green'
  }
  return ahead <= 15 ? 'yellow' : 'red'
}

const PACIFIC_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})

const PACIFIC_MONTHS: Record<string, number> = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
}

interface PacificParts {
  year: number
  month: string
  monthNum: number
  day: number
  weekday: string
  hour: string
  minute: string
  dayPeriod: string
}

function getPacificParts(ms: number): PacificParts {
  const parts = PACIFIC_FORMATTER.formatToParts(new Date(ms))
  let year = 0
  let month = ''
  let day = 0
  let weekday = ''
  let hour = ''
  let minute = ''
  let dayPeriod = ''

  for (const part of parts) {
    if (part.type === 'year') {
      year = Number(part.value)
    } else if (part.type === 'month') {
      month = part.value
    } else if (part.type === 'day') {
      day = Number(part.value)
    } else if (part.type === 'weekday') {
      weekday = part.value
    } else if (part.type === 'hour') {
      hour = part.value
    } else if (part.type === 'minute') {
      minute = part.value
    } else if (part.type === 'dayPeriod') {
      dayPeriod = part.value.toLowerCase().replace(/[^a-z]/g, '')
    }
  }

  const monthNum = PACIFIC_MONTHS[month] ?? 1
  return { year, month, monthNum, day, weekday, hour, minute, dayPeriod }
}

export function formatReset(resetAtMs: number | null, nowMs: number): string {
  if (resetAtMs === null) {
    return ''
  }
  if (resetAtMs <= nowMs) {
    return 'now'
  }

  const nowParts = getPacificParts(nowMs)
  const resetParts = getPacificParts(resetAtMs)

  // Use UTC midnight to calculate Pacific calendar day diff without DST skew
  const utcNow = Date.UTC(nowParts.year, nowParts.monthNum - 1, nowParts.day)
  const utcReset = Date.UTC(resetParts.year, resetParts.monthNum - 1, resetParts.day)
  const dayDiff = Math.round((utcReset - utcNow) / 86400000)

  const cleanHour = String(Number(resetParts.hour))
  const cleanMinute = resetParts.minute.padStart(2, '0')
  const time = `${cleanHour}:${cleanMinute}${resetParts.dayPeriod}`

  if (dayDiff === 0) {
    return time
  }
  if (dayDiff === 1) {
    return `tomorrow ${time}`
  }
  if (dayDiff >= 2 && dayDiff <= 6) {
    return `${resetParts.weekday} ${time}`
  }
  return `${resetParts.month} ${resetParts.day} ${time}`
}

export function shouldPollQuota(lastAtMs: number, nowMs: number, inFlight: boolean): boolean {
  if (inFlight) return false
  return nowMs - lastAtMs >= QUOTA_POLL_MS
}

export function isQuotaProcess(args: string): boolean {
  if (typeof args !== 'string') return false
  const trimmed = args.trim()
  return (args.includes('agy') && trimmed.endsWith(' /quota')) || args.includes('--print /quota')
}

/** One of Claude's own limits as the engine measures it (percent used, reset time as text). */
export type ClaudeLimit = { kind: string; percentUsed: number; resetsAt?: string }

/** Claude's 5-hour and weekly limits as a quota family: percent used, matching Claude Code's own readout. */
export function claudeQuotaFrom(limits: readonly ClaudeLimit[] | null | undefined): QuotaFamily | null {
  if (!limits || limits.length === 0) return null
  const win = (kind: string): QuotaWindow | null => {
    const l = limits.find(x => x.kind === kind)
    if (!l || typeof l.percentUsed !== 'number') return null
    const at = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    return { pct: Math.max(0, Math.min(100, Math.round(l.percentUsed))), resetAtMs: Number.isNaN(at) ? null : at }
  }
  const fiveHour = win('five_hour')
  const weekly = win('seven_day')
  return fiveHour || weekly ? { fiveHour, weekly } : null
}

/** agy reports percent remaining; the cards show percent used, like Claude's. */
export function asUsed(fam: QuotaFamily | null): QuotaFamily | null {
  if (!fam) return null
  const flip = (w: QuotaWindow | null): QuotaWindow | null => (w ? { ...w, pct: Math.round(100 - w.pct) } : null)
  return { fiveHour: flip(fam.fiveHour), weekly: flip(fam.weekly) }
}

export const QUOTA_RETRY_MS = 600000

/** Value to store as "last polled at". Normal: now. agy failing and no quota held: pushed forward so the next poll is QUOTA_RETRY_MS after now. */
export function nextQuotaPollAt(nowMs: number, ok: boolean, haveQuota: boolean): number {
  return !ok && !haveQuota ? nowMs + QUOTA_RETRY_MS - QUOTA_POLL_MS : nowMs
}

/** Show the Gemini card unless the last poll failed and there is no Gemini quota to show. */
export function showGeminiCard(failing: boolean, hasGemini: boolean): boolean {
  return hasGemini || !failing
}

