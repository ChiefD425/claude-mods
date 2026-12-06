import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

// The /mods switchboard: "cerebro-panel": false in ~/.claude/mods/switches.json turns this mod off in every chat.
let switchedOff = false
let switchWatch: { cancel: () => void } | null = null

async function readSwitch($: EngineInterface): Promise<void> {
  try {
    const home = ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/\\/g, '/')
    const path = `${home}/.claude/mods/switches.json`
    if (!home || !(await $.fs.exists(path))) {
      switchedOff = false
      return
    }
    const json = JSON.parse(String(await $.fs.read(path))) as Record<string, unknown> | null
    switchedOff = !!json && typeof json === 'object' && json['cerebro-panel'] === false
  } catch {
    switchedOff = false
  }
}

function watchSwitch($: EngineInterface): void {
  switchWatch ??= $.clock.every(3000, () => {
    void readSwitch($)
  })
}

import type { DirectCall, RunView, TaskView, Usage } from '../types'
import type { SubagentView } from '../types'
import { handoffTitle, newestHandoffs, resumePrompt, parseResumeArgs } from './handoffs'
import {
  applyAgentList,
  describeTool,
  hasRunningBackground,
  linkSpawn,
  noteToolUse,
  noteTurnComplete,
  noteTurnStep,
  recordFinish,
  recordStart,
  subagentTokens,
} from './subagents'
import { AgyCard, agyItemFromCall, agyItemFromTask, GEMINI, SubagentCards } from './cards'
import {
  asUsed,
  claudeQuotaFrom,
  formatReset,
  isQuotaProcess,
  nextQuotaPollAt,
  parseQuota,
  QUOTA_COMMAND,
  quotaColor,
  shouldPollQuota,
  showGeminiCard,
  weeklyQuotaColor,
} from './quota'
import type { Quota, QuotaFamily, QuotaWindow } from './quota'
export async function loadSubagents($: EngineInterface, sessionId: string): Promise<SubagentView[]> {
  try {
    const raw = await $.store.get('subagents')
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const map = raw as Record<string, SubagentView[]>
      const list = map[sessionId]
      if (Array.isArray(list)) {
        return list
      }
    }
    return []
  } catch {
    return []
  }
}

function sessionStartTime(views: SubagentView[]): number {
  if (!views || views.length === 0) return 0
  let min = Infinity
  for (const v of views) {
    if (typeof v.startedAtMs === 'number' && v.startedAtMs < min) {
      min = v.startedAtMs
    }
  }
  return min === Infinity ? 0 : min
}

export async function saveSubagents(
  $: EngineInterface,
  sessionId: string,
  list: SubagentView[]
): Promise<void> {
  try {
    let map: Record<string, SubagentView[]> = {}
    try {
      const raw = await $.store.get('subagents')
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        map = { ...(raw as Record<string, SubagentView[]>) }
      }
    } catch {}
    map[sessionId] = list

    const entries = Object.entries(map)
    if (entries.length > 20) {
      entries.sort((a, b) => sessionStartTime(b[1]) - sessionStartTime(a[1]))
      const trimmed = Object.fromEntries(entries.slice(0, 20))
      await $.store.set('subagents', trimmed)
    } else {
      await $.store.set('subagents', map)
    }
  } catch {}
}


const PANE = 'cerebro-runs'
export const SESSION_START = Date.now()
let sessionStartMs = SESSION_START
let sessionStartResolved = false

export async function resolveSessionStart($: EngineInterface, nowMs: number): Promise<number> {
  try {
    const id = await $.session.id()
    const raw = await $.store.get('sessionStarts')
    const map: Record<string, number> =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? { ...(raw as Record<string, number>) }
        : {}
    if (typeof map[id] === 'number') {
      return map[id]
    }
    // First sighting may come hours into a session (the mod installed mid-way): go back to when it began.
    const began = (await $.session.usage().catch(() => undefined))?.startedAt
    map[id] = typeof began === 'number' && began > 0 && began < nowMs ? began : nowMs
    const sortedEntries = Object.entries(map)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
    const trimmedMap: Record<string, number> = Object.fromEntries(sortedEntries)
    await $.store.set('sessionStarts', trimmedMap)
    return map[id]
  } catch (err) {
    console.error('resolveSessionStart error:', err)
    return SESSION_START
  }
}

export const PS_PROCESS_SCRIPT =
  `$now = Get-Date; 'PID PPID ELAPSED_SECONDS COMMANDLINE'; Get-CimInstance Win32_Process -Filter "Name = 'agy.exe' or Name = 'python.exe' or Name = 'pythonw.exe'" | ForEach-Object { $elapsed = if ($_.CreationDate) { [int][Math]::Max(0, [Math]::Floor(($now - $_.CreationDate).TotalSeconds)) } else { 0 }; $cmd = if ($_.CommandLine) { $_.CommandLine -replace '[\\r\\n]+', ' ' } else { '' }; "$($_.ProcessId) $($_.ParentProcessId) $elapsed $cmd" }`

const autoOpenedForAtom = atom({ plugin: 'cerebro-panel', key: 'autoOpenedFor' } as const, '')
const pollAtom = atom({ plugin: 'cerebro-panel', key: 'poll' } as const, { at: 0, files: 0, error: '', runsDir: '' })
const subagentsVersionAtom = atom({ plugin: 'cerebro-panel', key: 'subagentsVersion' } as const, 0)
const quotaVersionAtom = atom({ plugin: 'cerebro-panel', key: 'quotaVersion' } as const, 0)

// Module-level variables
let latestRuns: RunView[] = []
let latestDirectCalls: DirectCall[] = []
let toggledRuns = new Set<string>()
let latestRunsDir = ''
let subagents: SubagentView[] = []
let subagentSessionId = ''
let latestQuota: Quota | null = null
// Claude's own 5-hour and weekly limits, as the engine last measured them.
let latestClaude: QuotaFamily | null = null
let quotaPolledAt = 0
let quotaInFlight = false
let quotaFailing = false
export function setSubagentsForTest(list: SubagentView[]): void { subagents = list }
export function setQuotaForTest(q: Quota | null): void { latestQuota = q }

export function isRunCollapsed(run: RunView, newestFinishedRunId: string, toggled: Set<string>): boolean {
  const defaultCollapsed = (run.state !== 'live' || Boolean(run.isStale)) && run.runId !== newestFinishedRunId
  return defaultCollapsed !== toggled.has(run.runId)
}

export function toggleDoneCollapsed(runId: string): void {
  if (toggledRuns.has(runId)) {
    toggledRuns.delete(runId)
  } else {
    toggledRuns.add(runId)
  }
}

export function isDoneCollapsedFor(runId: string): boolean {
  const run = latestRuns.find(r => r.runId === runId)
  const newestFinishedRun = latestRuns.find(r => r.state !== 'live' || r.isStale)
  const newestFinishedRunId = newestFinishedRun?.runId ?? ''
  if (!run) {
    return toggledRuns.has(runId)
  }
  return isRunCollapsed(run, newestFinishedRunId, toggledRuns)
}

// Module-level cache: file name -> { mtimeMs, view }
const runCache = new Map<string, { mtimeMs: number; view: RunView }>()

export function setModuleStateForTest(
  runs: RunView[],
  directCalls: DirectCall[] = [],
  doneCollapsed = false,
  runsDir = '',
): void {
  latestRuns = runs
  latestDirectCalls = directCalls
  latestRunsDir = runsDir
  toggledRuns = new Set()
  if (doneCollapsed) {
    const newestFinishedRun = runs.find(r => r.state !== 'live' || r.isStale)
    const newestFinishedRunId = newestFinishedRun?.runId ?? ''
    for (const run of runs) {
      const defaultCollapsed = (run.state !== 'live' || Boolean(run.isStale)) && run.runId !== newestFinishedRunId
      if (!defaultCollapsed) {
        toggledRuns.add(run.runId)
      }
    }
  }
}

export function selectSessionRuns(views: RunView[], sinceMs: number): RunView[] {
  // Newest attempt wins: drop a run file whose every task key reappears in a newer file of the same run name.
  const seen = new Map<string, Set<string>>()
  const latest = [...views]
    .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0))
    .filter(r => {
      const keys = seen.get(r.runName) ?? new Set<string>()
      const superseded = r.runName !== '' && r.tasks.length > 0 && r.tasks.every(t => keys.has(t.key))
      for (const t of r.tasks) keys.add(t.key)
      seen.set(r.runName, keys)
      return !superseded
    })
  const kept = latest
    .filter(r => {
      if (r.state === 'live' && !r.isStale) return true
      const t = Date.parse(r.startedAt)
      return !Number.isNaN(t) && t >= sinceMs
    })
    // A stale run's process is gone, so its unfinished tasks are lost, not running.
    .map(r => (r.isStale ? { ...r, tasks: r.tasks.map(t => (isFinishedTask(t) ? t : { ...t, status: 'lost' })) } : r))
  return kept.sort((a, b) => {
    const aLive = a.state === 'live' && !a.isStale
    const bLive = b.state === 'live' && !b.isStale
    if (aLive !== bLive) {
      return aLive ? -1 : 1
    }
    const aTime = Date.parse(a.startedAt) || 0
    const bTime = Date.parse(b.startedAt) || 0
    return bTime - aTime
  })
}

export function isFinishedTask(t: { status: string }): boolean {
  return t.status !== 'running' && t.status !== 'queued'
}

function getFirstToken(cmd: string): string {
  const trimmed = cmd.trim()
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1)
    if (end !== -1) {
      return trimmed.slice(0, end + 1)
    }
  } else if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1)
    if (end !== -1) {
      return trimmed.slice(0, end + 1)
    }
  }
  return trimmed.split(/\s+/)[0] ?? ''
}

function isAgyProcess(args: string): boolean {
  const firstToken = getFirstToken(args)
  let unquoted = firstToken
  if (
    (unquoted.startsWith('"') && unquoted.endsWith('"')) ||
    (unquoted.startsWith("'") && unquoted.endsWith("'"))
  ) {
    unquoted = unquoted.slice(1, -1)
  }
  const basename = unquoted.split(/[/\\]/).pop() ?? ''
  const noExt = basename.replace(/\.exe$/i, '')
  return noExt.toLowerCase() === 'agy'
}

export function parseEtime(text: string): number {
  if (typeof text !== 'string') return 0
  const trimmed = text.trim()
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed)
  }
  const m = trimmed.match(/^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/)
  if (!m) return 0
  const days = m[1] ? Number(m[1]) : 0
  const hours = m[2] ? Number(m[2]) : 0
  const minutes = Number(m[3])
  const seconds = Number(m[4])
  return days * 86400 + hours * 3600 + minutes * 60 + seconds
}

// agy-print.js writes ISO strings, while tests and older callers may pass epoch ms.
function tsMs(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') {
    const ms = Date.parse(v)
    return Number.isFinite(ms) ? ms : 0
  }
  return 0
}

export function buildDirectCalls(
  psText: string,
  jsonlText: string,
  nowMs: number,
  sinceMs = 0,
  cerebroDirs: ReadonlySet<string> = new Set(),
): DirectCall[] {
  const psLines = psText.split('\n')
  const psRows: { pid: number; ppid: number; etimes: number; args: string }[] = []
  const psRowsByPid = new Map<number, { pid: number; ppid: number; etimes: number; args: string }>()

  for (let i = 1; i < psLines.length; i++) {
    const line = psLines[i]?.trim() ?? ''
    if (!line) continue
    const m = line.match(/^(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/)
    if (!m) continue
    const args = m[4] ?? ''
    if (isQuotaProcess(args)) continue
    const row = {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      etimes: parseEtime(m[3]),
      args,
    }
    psRows.push(row)
    psRowsByPid.set(row.pid, row)
  }

  // Parse jsonlText
  const starts = new Map<string, any>()
  const ends = new Map<string, any>()
  const startOrder: string[] = []

  for (const line of jsonlText.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const obj = JSON.parse(trimmed)
      if (obj.ev === 'start' && typeof obj.id === 'string') {
        if (String(obj.head ?? '').trim() === '/quota') continue
        starts.set(obj.id, obj)
        startOrder.push(obj.id)
      } else if (obj.ev === 'end' && typeof obj.id === 'string') {
        ends.set(obj.id, obj)
      }
    } catch {
      // ignore malformed lines
    }
  }

  // Find live agy calls in ps
  const livePsCalls: typeof psRows = []
  for (const row of psRows) {
    const args = row.args
    const isAgy = isAgyProcess(args)
    const isPrint = args.includes(' --print') || args.includes(' -p ')
    const isNotHub = !args.includes('--hub')
    if (isAgy && isPrint && isNotHub) {
      // Cerebro may launch agy through the token wrapper, so look a few ancestors up, not just the parent.
      let ancestor = psRowsByPid.get(row.ppid)
      let underCerebro = false
      for (let depth = 0; ancestor && depth < 4; depth++) {
        // Match both the upstream ringer.py and the mini_cerebro.py stand-in.
        if (ancestor.args.includes('ringer.py') || ancestor.args.includes('mini_cerebro.py')) {
          underCerebro = true
          break
        }
        ancestor = psRowsByPid.get(ancestor.ppid)
      }
      if (underCerebro) continue // Cerebro tasks have their own card
      livePsCalls.push(row)
    }
  }

  const liveCalls: DirectCall[] = []
  const claimedLivePids = new Set<number>()
  const claimedStartIds = new Set<string>()

  // Log pairing: start line without end line
  for (const [id, start] of starts.entries()) {
    if (!ends.has(id)) {
      const childRow = psRows.find(r => r.ppid === start.pid)
      if (childRow) {
        claimedLivePids.add(childRow.pid)
        claimedStartIds.add(id)
        liveCalls.push({
          id,
          state: 'live',
          head: typeof start.head === 'string' ? start.head : '',
          model: typeof start.model === 'string' ? start.model : '',
          cwd: typeof start.cwd === 'string' ? start.cwd : '',
          elapsedS: childRow.etimes,
          inputTokens: 0,
          outputTokens: 0,
        })
      }
    }
  }

  // Live bare calls in ps that weren't claimed as a wrapper's child
  for (const row of livePsCalls) {
    if (claimedLivePids.has(row.pid)) continue
    const parts = row.args.split(/\s+/)
    const mIdx = parts.indexOf('--model')
    let model = mIdx >= 0 && mIdx + 1 < parts.length ? (parts[mIdx + 1] ?? '') : ''
    if ((model.startsWith('"') && model.endsWith('"')) || (model.startsWith("'") && model.endsWith("'"))) {
      model = model.slice(1, -1)
    }

    let head = ''
    const pIdx = row.args.indexOf('--print ')
    const pShortIdx = row.args.indexOf('-p ')
    if (pIdx >= 0) {
      head = row.args.slice(pIdx + '--print '.length).trim()
    } else if (pShortIdx >= 0) {
      head = row.args.slice(pShortIdx + '-p '.length).trim()
    }
    if ((head.startsWith('"') && head.endsWith('"')) || (head.startsWith("'") && head.endsWith("'"))) {
      head = head.slice(1, -1).trim()
    }
    head = head.replace(/\s+/g, ' ').slice(0, 80)

    liveCalls.push({
      id: `ps-${row.pid}`,
      state: 'live',
      head,
      model,
      cwd: '',
      elapsedS: row.etimes,
      inputTokens: 0,
      outputTokens: 0,
    })
  }

  // Finished and lost calls from jsonl
  const pastCalls: { call: DirectCall; startTs: number }[] = []
  for (const id of startOrder) {
    if (claimedStartIds.has(id)) continue
    const start = starts.get(id)
    if (!start) continue

    const startTs = tsMs(start.ts)
    const end = ends.get(id)
    if (end) {
      const endTs = tsMs(end.ts)
      const elapsedS = Math.max(0, Math.round((endTs - startTs) / 1000))
      pastCalls.push({
        call: {
          id,
          state: end.ok ? 'done' : 'fail',
          head: typeof start.head === 'string' ? start.head : '',
          model: typeof start.model === 'string' ? start.model : '',
          cwd: typeof start.cwd === 'string' ? start.cwd : '',
          elapsedS,
          inputTokens: typeof end.inputTokens === 'number' ? end.inputTokens : 0,
          outputTokens: typeof end.outputTokens === 'number' ? end.outputTokens : 0,
        },
        startTs,
      })
    } else {
      const ageMs = nowMs - startTs
      if (ageMs > 60_000) {
        pastCalls.push({
          call: {
            id,
            state: 'lost',
            head: typeof start.head === 'string' ? start.head : '',
            model: typeof start.model === 'string' ? start.model : '',
            cwd: typeof start.cwd === 'string' ? start.cwd : '',
            elapsedS: Math.round(ageMs / 1000),
            inputTokens: 0,
            outputTokens: 0,
          },
          startTs,
        })
      }
    }
  }

  const cutoffMs = sinceMs > 0 ? sinceMs : nowMs - 60 * 60 * 1000
  const recentPast = pastCalls
    .filter(item => item.startTs >= cutoffMs)
    .sort((a, b) => b.startTs - a.startTs)
    .map(item => item.call)

  return [...liveCalls, ...recentPast].filter(c => !cerebroDirs.has(c.cwd))
}

const CHIP_PALETTE = {
  green: { bg: '#1f3a2a', fg: '#7ee787' },
  red: { bg: '#3d1f26', fg: '#ff9bab' },
  yellow: { bg: '#3a321a', fg: '#e3b341' },
  gray: { bg: '#2a2f36', fg: '#9da7b3' },
  blue: { bg: '#1b2f4a', fg: '#79c0ff' },
} as const

type ChipTone = keyof typeof CHIP_PALETTE

function chip(label: string, tone: ChipTone, TextComponent: any) {
  const { bg, fg } = CHIP_PALETTE[tone]
  return (
    <TextComponent backgroundColor={bg} color={fg} bold>
      {' ' + label + ' '}
    </TextComponent>
  )
}

function parseModelTier(model: string): { tier: string; modelName: string; color: string } {
  const parts = model.split('-')
  const last = parts[parts.length - 1] ?? ''
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(last)) {
    const modelName = parts.slice(0, -1).join('-')
    let color = 'white'
    if (last === 'low') color = 'green'
    else if (last === 'medium') color = 'cyan'
    else if (last === 'high') color = 'yellow'
    else if (last === 'xhigh' || last === 'max') color = 'red'
    return { tier: last, modelName, color }
  }
  return { tier: '', modelName: model, color: 'gray' }
}

function formatElapsed(sec: number): string {
  const total = Math.max(0, Math.floor(sec))
  const m = Math.floor(total / 60)
  const s = total % 60
  const h = Math.floor(m / 60)
  if (h > 0) {
    const remM = m % 60
    return `${h}:${String(remM).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatTokens(n: number): string {
  if (n <= 0) return ''
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

export function sessionTokens(runs: RunView[], calls: DirectCall[], sessionStartMs: number): number {
  let total = 0
  for (const run of runs) {
    const t = Date.parse(run.startedAt)
    if (!Number.isNaN(t) && t >= sessionStartMs) {
      if (typeof run.tokens === 'number' && run.tokens > 0) {
        total += run.tokens
      }
    }
  }
  for (const call of calls) {
    const callAny = call as any
    const rawTime = callAny.startedAt ?? callAny.ts ?? callAny.startTs
    const t = typeof rawTime === 'string' ? Date.parse(rawTime) : typeof rawTime === 'number' ? rawTime : undefined
    if (t === undefined || Number.isNaN(t) || t >= sessionStartMs) {
      const inTok = typeof call.inputTokens === 'number' ? call.inputTokens : 0
      const outTok = typeof call.outputTokens === 'number' ? call.outputTokens : 0
      total += inTok + outTok
    }
  }
  return total
}

export function toUsage(raw: unknown): Usage {
  const o = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const num = (v: unknown): number => (typeof v === 'number' ? v : 0)
  return {
    input: num(o.input),
    output: num(o.output),
    thinking: num(o.thinking),
    cacheRead: num(o.cache_read),
  }
}

export function sessionUsage(runs: RunView[], sessionStartMs: number): Usage {
  const sum: Usage = { input: 0, output: 0, thinking: 0, cacheRead: 0 }
  for (const run of runs) {
    const t = Date.parse(run.startedAt)
    if (!Number.isNaN(t) && t >= sessionStartMs) {
      sum.input += run.usage.input
      sum.output += run.usage.output
      sum.thinking += run.usage.thinking
      sum.cacheRead += run.usage.cacheRead
    }
  }
  return sum
}

export function formatUsage(u: Usage): string {
  const parts: string[] = []
  if (u.input > 0) parts.push(`in ${formatTokens(u.input)}`)
  if (u.output > 0) parts.push(`out ${formatTokens(u.output)}`)
  if (u.thinking > 0) parts.push(`think ${formatTokens(u.thinking)}`)
  if (u.cacheRead > 0) parts.push(`cache ${formatTokens(u.cacheRead)}`)
  return parts.join(' · ')
}

function extractFailNote(tail: unknown): string {
  let line = ''
  if (typeof tail === 'string') {
    line = tail.split('\n')[0] ?? ''
  } else if (Array.isArray(tail) && tail.length > 0) {
    line = String(tail[0] ?? '').split('\n')[0] ?? ''
  }
  return line.slice(0, 160)
}

export function toTaskView(t: any): TaskView {
  return {
    key: typeof t.key === 'string' ? t.key : '',
    taskdir: typeof t.taskdir === 'string' ? t.taskdir : '',
    engine: typeof t.engine === 'string' ? t.engine : '',
    model: typeof t.model === 'string' ? t.model : '',
    status: typeof t.status === 'string' ? t.status : '',
    attempts: typeof t.attempts === 'number' ? t.attempts : 0,
    elapsedS: typeof t.elapsed_s === 'number' ? t.elapsed_s : 0,
    timeoutS: typeof t.timeout_s === 'number' ? t.timeout_s : 0,
    verdict: typeof t.verdict === 'string' ? t.verdict : '',
    failNote: extractFailNote(t.check_output_tail),
    tokens: typeof t.tokens === 'number' ? t.tokens : 0,
    usage: toUsage(t.usage),
  }
}

export function toRunView(parsed: any, mtimeMs: number, nowMs: number): RunView {
  const state = typeof parsed.state === 'string' ? parsed.state : ''
  const isStale = state === 'live' && nowMs - mtimeMs > 120_000
  return {
    runId: typeof parsed.run_id === 'string' ? parsed.run_id : '',
    runName: typeof parsed.run_name === 'string' ? parsed.run_name : '',
    state,
    startedAt: typeof parsed.started_at === 'string' ? parsed.started_at : '',
    elapsedS: typeof parsed.elapsed_s === 'number' ? parsed.elapsed_s : 0,
    pass: typeof parsed.pass === 'number' ? parsed.pass : 0,
    fail: typeof parsed.fail === 'number' ? parsed.fail : 0,
    isFinished: Boolean(parsed.finished),
    isStale,
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks.map(toTaskView) : [],
    tokens: typeof parsed.tokens === 'number' ? parsed.tokens : 0,
    usage: toUsage(parsed.usage),
  }
}

async function recordPoll(
  $: EngineInterface,
  files: number,
  error: string,
  forceNow?: number,
  runsDir = latestRunsDir,
): Promise<void> {
  const now = forceNow ?? (await $.clock.now())
  const prev = await read($, pollAtom)
  const currentRunsDir = runsDir || prev.runsDir || ''
  if (
    forceNow !== undefined ||
    prev.files !== files ||
    prev.error !== error ||
    prev.runsDir !== currentRunsDir ||
    now - prev.at >= 10000
  ) {
    await update($, pollAtom, () => ({ at: now, files, error, runsDir: currentRunsDir }))
  }
}

async function pollQuota($: EngineInterface): Promise<void> {
  if (!shouldPollQuota(quotaPolledAt, Date.now(), quotaInFlight)) {
    return
  }
  quotaInFlight = true
  quotaPolledAt = Date.now()
  let ok = false
  try {
    const res = await Promise.race([
      $.process.run(QUOTA_COMMAND),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('quota poll timed out')), 25000)),
    ])
    const next = parseQuota(res.stdout ?? '')
    ok = next !== null
    if (next !== null && JSON.stringify(next) !== JSON.stringify(latestQuota)) {
      latestQuota = next
      await update($, quotaVersionAtom, n => n + 1)
    }
  } catch {
    // Keep last good value on network/timeout failure so panel never shows transient errors
  } finally {
    quotaInFlight = false
  }
  quotaPolledAt = nextQuotaPollAt(Date.now(), ok, latestQuota !== null)
  if (quotaFailing === ok) {
    quotaFailing = !ok
    try {
      await update($, quotaVersionAtom, n => n + 1)
    } catch {
      // advisory: a failed redraw nudge never matters
    }
  }
}

async function pollRuns($: EngineInterface): Promise<void> {
  console.log('pollRuns entering')
  if (!sessionStartResolved) {
    sessionStartResolved = true
    sessionStartMs = await resolveSessionStart($, await $.clock.now())
  }
  void pollQuota($)
  void loadHandoffs($)
  let jsonFilesCount = 0
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
    if (!home) {
      await recordPoll($, 0, 'cannot resolve home directory')
      return
    }
    const runsDir = `${home}/.cerebro/runs`
    const callsLog = `${home}/.cerebro/agy-calls.jsonl`
    latestRunsDir = runsDir

    let entries: any[]
    try {
      entries = await $.fs.list(runsDir)
    } catch (err) {
      // no runs dir yet is the normal state before the first swarm, not an error
      if (!/ENOENT/.test(String(err))) {
        await recordPoll($, 0, `list: ${String(err).slice(0, 160)}`)
        return
      }
      entries = []
    }

    const jsonFiles = entries.filter(e => e.name.endsWith('.json'))
    jsonFilesCount = jsonFiles.length

    // Clean up cache entries whose files no longer exist
    const currentFileNames = new Set(jsonFiles.map(f => f.name))
    for (const cachedName of runCache.keys()) {
      if (!currentFileNames.has(cachedName)) {
        runCache.delete(cachedName)
      }
    }

    const nowMs = await $.clock.now()
    let selectedRuns: RunView[] = []

    if (jsonFiles.length > 0) {
      const parsedViews: RunView[] = []
      for (const f of jsonFiles) {
        const cached = runCache.get(f.name)
        if (cached && cached.mtimeMs === f.mtimeMs) {
          // Update staleness if time progressed
          const isStale = cached.view.state === 'live' && nowMs - f.mtimeMs > 120_000
          if (cached.view.isStale !== isStale) {
            cached.view = { ...cached.view, isStale }
          }
          parsedViews.push(cached.view)
        } else {
          try {
            const raw = await $.fs.read(`${runsDir}/${f.name}`)
            const parsed = JSON.parse(raw)
            const view = toRunView(parsed, f.mtimeMs, nowMs)
            runCache.set(f.name, { mtimeMs: f.mtimeMs, view })
            parsedViews.push(view)
          } catch (err) {
            await recordPoll($, jsonFilesCount, `read/parse: ${String(err).slice(0, 160)}`)
            return
          }
        }
      }

      selectedRuns = selectSessionRuns(parsedViews, sessionStartMs)
      console.log('pollRuns parsedViews:', parsedViews.length, 'sessionStartMs:', sessionStartMs, 'selectedRuns:', selectedRuns.length)

      // Auto-open still fires once per newest live runId
      const liveRuns = selectedRuns.filter(r => r.state === 'live')
      const newestLive = liveRuns.find(r => r.runId && !r.isStale) ?? liveRuns[0]
      if (newestLive && newestLive.runId) {
        const openedFor = await read($, autoOpenedForAtom)
        if (openedFor !== newestLive.runId) {
          await update($, autoOpenedForAtom, () => newestLive.runId)
          await ensurePaneOpen($)
        }
      }
    }

    // Fetch direct agy calls
    let psText = ''
    try {
      const isWindows = (await $.env.get('OS')) === 'Windows_NT'
      const psRes = await $.process.run(
        isWindows
          ? ['powershell', '-NoProfile', '-NonInteractive', '-Command', PS_PROCESS_SCRIPT]
          : ['ps', '-eo', 'pid,ppid,etime,args'],
      )
      psText = psRes.stdout ?? ''
    } catch {
      psText = ''
    }

    let jsonlText = ''
    try {
      const rawLog = await $.fs.read(callsLog)
      let lines = rawLog.split(/\r?\n/)
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop()
      }
      jsonlText = lines.slice(-2000).join('\n')
    } catch {
      jsonlText = ''
    }

    // Calls run inside a Cerebro task folder already have a task card.
    const cerebroDirs = new Set(selectedRuns.flatMap(r => r.tasks.map(t => t.taskdir)).filter(Boolean))
    const nextDirectCalls = buildDirectCalls(psText, jsonlText, nowMs, sessionStartMs, cerebroDirs)

    for (const c of nextDirectCalls) {
      if (c.state === 'live' && !openedForCalls.has(c.id)) {
        openedForCalls.add(c.id)
        await ensurePaneOpen($)
      }
    }

    // Check if runs or directCalls changed
    const runsChanged = JSON.stringify(latestRuns) !== JSON.stringify(selectedRuns)
    const directCallsChanged = JSON.stringify(latestDirectCalls) !== JSON.stringify(nextDirectCalls)

    latestRuns = selectedRuns
    latestDirectCalls = nextDirectCalls

    if (hasRunningBackground(subagents)) {
      try {
        const infos = await $.agent.list()
        const next = applyAgentList(subagents, infos, nowMs)
        if (JSON.stringify(next) !== JSON.stringify(subagents)) {
          subagents = next
          await update($, subagentsVersionAtom, n => n + 1)
          if (subagentSessionId) void saveSubagents($, subagentSessionId, subagents)
        }
      } catch {}
    }

    const forceNow = runsChanged || directCallsChanged ? nowMs : undefined
    await recordPoll($, jsonFilesCount, '', forceNow)

    // Status bar update
    const nRuns = latestRuns.length
    const mCalls = latestDirectCalls.length
    const hasLiveRun = latestRuns.some(r => r.state === 'live' && !r.isStale)
    const hasLiveCall = latestDirectCalls.some(c => c.state === 'live')
    if (nRuns + mCalls > 0 && (hasLiveRun || hasLiveCall)) {
      await $.ui.status(`cerebro: ${nRuns} runs, ${mCalls} agy calls`)
    } else {
      await $.ui.status(undefined)
    }
  } catch (err) {
    try {
      await recordPoll($, jsonFilesCount, String(err).slice(0, 160))
    } catch {
      // ignore
    }
  }
}

// Open the pane for any dispatch. Reopens if the user closed it; does nothing while it is open.
async function ensurePaneOpen($: EngineInterface): Promise<void> {
  if (switchedOff) return
  try {
    const panes = await $.ui.panes()
    if (!panes.some(p => p.id === PANE)) void $.ui.open({ id: PANE, title: 'Cerebro' })
  } catch {}
}

// A Bash command that starts a direct agy --print call (token wrapper or bare agy).
export const AGY_DISPATCH = /agy-print\.js|(^|[\s;&|(])agy\s[^\n]*--print\b/

// Direct-call ids the pane was already opened for, so the poll does not reopen a pane the user closed.
const openedForCalls = new Set<string>()

let isPolling = false

// cache-keeper's saved session handoffs, newest first
type HandoffView = { name: string; path: string; when: string; title: string }
const HANDOFF_LIMIT = 9
let latestHandoffs: HandoffView[] = []
const handoffTitles = new Map<string, string>()

async function loadHandoffs($: EngineInterface): Promise<void> {
  try {
    const home = ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/\\/g, '/')
    if (!home) return
    const dir = `${home}/.claude/mods-data/cache-keeper/handoffs`
    let names: string[] = []
    const stamps = new Map<string, string>()
    try {
      for (const f of await $.fs.list(dir)) {
        names.push(String(f.name))
        stamps.set(String(f.name), `${f.size}:${f.mtimeMs}`)
      }
    } catch {
      names = [] // no handoff saved yet
    }
    const next: HandoffView[] = []
    for (const h of newestHandoffs(names, HANDOFF_LIMIT)) {
      const path = `${dir}/${h.name}`
      const cacheKey = `${h.name}:${stamps.get(h.name) ?? ''}`
      let title = handoffTitles.get(cacheKey)
      if (title === undefined) {
        try {
          title = handoffTitle(String(await $.fs.read(path)))
        } catch {
          title = h.project
        }
        handoffTitles.set(cacheKey, title)
      }
      next.push({ name: h.name, path, when: h.when, title })
    }
    const changed = next.map(handoff => handoff.name + handoff.title).join('|') !== latestHandoffs.map(handoff => handoff.name + handoff.title).join('|')
    latestHandoffs = next
    if (changed) $.ui.invalidate('ui.render')
  } catch {}
}

// Puts the handoff in the prompt box of this chat; the user presses Enter to send it
async function resumeHandoff($: EngineInterface, h: HandoffView): Promise<void> {
  let text = ''
  try {
    text = String(await $.fs.read(h.path))
  } catch {}
  if (!text.trim()) {
    $.ui.toast(`Could not read the handoff at ${h.path}.`, { timeoutMs: 8000 })
    return
  }
  let filled = false
  try {
    const draft = (await $.prompt.read()).text
    const prompt = resumePrompt(h.path, text)
    filled = draft.trim()
      ? !!(await $.prompt.fill({ text: `\n\n${prompt}`, mode: 'append' })).isFilled
      : !!(await $.prompt.fill({ text: prompt })).isFilled
  } catch {
    filled = false
  }
  $.ui.toast(
    filled
      ? `Handoff "${h.title}" is in the prompt box: press Enter to send it.`
      : `Could not fill the prompt box. The handoff is saved at ${h.path}.`,
    { timeoutMs: 10000 },
  )
}

// n = 0 asks which (newest first), n >= 1 takes the nth newest
async function pickAndResume($: EngineInterface, n: number): Promise<void> {
  await loadHandoffs($)
  const list = latestHandoffs
  if (list.length === 0) {
    $.ui.toast('No saved handoff yet. cache-keeper saves one when you press h on its band or type /handoff.', { timeoutMs: 8000 })
    return
  }
  let h: HandoffView | undefined
  if (n > 0) {
    h = list[n - 1]
    if (!h) {
      $.ui.toast(`Only ${list.length} recent handoff${list.length === 1 ? '' : 's'}: pick 1-${list.length}.`, { timeoutMs: 8000 })
      return
    }
  } else if (list.length === 1) {
    h = list[0]
  } else {
    // $.ui.ask shows at most 4 options; older ones via the pane or /cerebro resume n
    const labels = list.slice(0, 4).map((x, i) => `${i + 1}. ${x.when} ${x.title}`)
    let answer = ''
    try {
      answer = await $.ui.ask('Resume which session handoff?', labels)
    } catch {
      return // dismissed
    }
    h = list[labels.indexOf(answer)]
    if (!h) return
  }
  await resumeHandoff($, h)
}

function ensurePolling($: EngineInterface): void {
  if (isPolling) return
  isPolling = true
  $.clock.every(2000, () => {
    void pollRuns($)
  })
  void pollRuns($)
}

function renderQuotaLine(
  label: string,
  win: QuotaWindow | null | undefined,
  nowMs: number,
  compact: boolean,
  used: boolean,
  Box: any,
  Text: any,
  weekly = false,
) {
  if (!win) {
    return <Text dimColor>{`${label} —`}</Text>
  }
  const resetText = formatReset(win.resetAtMs, nowMs)
  const color = weekly ? weeklyQuotaColor(win, nowMs, used) : quotaColor(win.pct, used)
  if (!compact || !resetText) {
    return (
      <Text>
        <Text dimColor>{`${label} `}</Text>
        <Text color={color}>{`${win.pct}%`}</Text>
        {resetText ? <Text dimColor>{` ${resetText}`}</Text> : null}
      </Text>
    )
  }
  return (
    <Box flexDirection="column">
      <Text>
        <Text dimColor>{`${label} `}</Text>
        <Text color={color}>{`${win.pct}%`}</Text>
      </Text>
      <Text dimColor>{`   ${resetText}`}</Text>
    </Box>
  )
}

function QuotaCard({
  title,
  fam,
  nowMs,
  compact,
  used = false,
  Box,
  Text,
}: {
  title: string
  fam: QuotaFamily | null
  nowMs: number
  compact: boolean
  used?: boolean
  Box: any
  Text: any
}) {
  return (
    <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
      <Text dimColor>{title}</Text>
      {renderQuotaLine('5h', fam?.fiveHour, nowMs, compact, used, Box, Text)}
      {renderQuotaLine('wk', fam?.weekly, nowMs, compact, used, Box, Text, true)}
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await readSwitch($)
    watchSwitch($)

    try {
      await $.command.register({
        name: 'cerebro',
        description: 'show or hide the Cerebro panel; /cerebro resume [n] puts a saved session handoff in the prompt box',
        argumentHint: '[resume [n]]',
      })
    } catch (err) {
      // A skill or command already holding the name makes the engine refuse it; the pane must still run
      $.ui.toast(`Cerebro: /cerebro is taken (${String((err as Error)?.message ?? err)}). The pane still opens on its own.`, { timeoutMs: 10000 })
    }

    if (!sessionStartResolved) {
      sessionStartResolved = true
      sessionStartMs = await resolveSessionStart($, await $.clock.now())
    }
    try { subagentSessionId = await $.session.id(); subagents = await loadSubagents($, subagentSessionId) } catch {}
    try { latestClaude = claudeQuotaFrom((await $.session.usage()).rateLimits) } catch {}

    ensurePolling($)

    // Show the pane at every session start. /cerebro still toggles it.
    await ensurePaneOpen($)

    return next(e)
  })

  // The engine's measurements carry Claude's rate limits: keep them for the quota row.
  on('session.measure', async ($, e, next) => {
    if (switchedOff) return next(e)
    try {
      const q = claudeQuotaFrom(e.rateLimits)
      if (q && JSON.stringify(q) !== JSON.stringify(latestClaude)) {
        latestClaude = q
        void update($, quotaVersionAtom, n => n + 1)
      }
    } catch {}
    return next(e)
  })

  on('command.run', { command: 'cerebro' }, async ($, e) => {
    if (switchedOff) return { text: 'Cerebro is off. Turn it on with /mods.' }
    const resume = parseResumeArgs(String(e.args || ''))
    if (resume === -1) return { text: 'Usage: /cerebro resume [n], where 1 is the newest handoff.' }
    if (resume !== null) {
      // Off the hook: a picker opened inside a hook the session is waiting on is refused
      $.clock.after(50, () => {
        void pickAndResume($, resume)
      })
      return { text: 'Loading a saved session handoff into the prompt box.' }
    }
    ensurePolling($)
    const panes = await $.ui.panes()
    const isOpen = panes.some(p => p.id === PANE)
    if (isOpen) {
      await $.ui.close({ id: PANE })
      return { text: 'closed' }
    } else {
      await $.ui.open({ id: PANE, title: 'Cerebro' })
      return { text: 'opened' }
    }
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (switchedOff) return next(e)
    await ensurePaneOpen($)
    const now = await $.clock.now()
    subagents = recordStart(subagents, e, now)
    const key = subagents[subagents.length - 1]!.key
    void update($, subagentsVersionAtom, n => n + 1)
    const outcome = await next(e)
    subagents = recordFinish(subagents, key, outcome, await $.clock.now())
    void update($, subagentsVersionAtom, n => n + 1)
    if (subagentSessionId) void saveSubagents($, subagentSessionId, subagents)
    return outcome
  }).catch(($, e, next) => next(e))

  // A subagent's spawn answers its agentId: tie it to the Agent row (or add a row).
  on('agent.spawn', async ($, e, next) => {
    if (switchedOff) return next(e)
    await ensurePaneOpen($)
    const r = await next(e)
    try {
      const id = (r as { agentId?: string }).agentId
      if (id) {
        const model = e.model ?? (r as { model?: string }).model ?? ''
        subagents = linkSpawn(subagents, id, e.description ?? '', e.subagentType ?? '', model, await $.clock.now())
        void update($, subagentsVersionAtom, n => n + 1)
        if (subagentSessionId) void saveSubagents($, subagentSessionId, subagents)
      }
    } catch {}
    return r
  }).catch(($, e, next) => next(e))

  // Every tool call inside a subagent's loop: its live line and step count. Main-chat calls pass by.
  on('tool.call', async ($, e, next) => {
    if (switchedOff) return next(e)
    if (e.tool === 'Bash' && AGY_DISPATCH.test(String((e as { command?: string }).command ?? ''))) {
      await ensurePaneOpen($)
    }
    const id = (e as { agentId?: string }).agentId
    if (id) {
      try {
        const before = subagents
        subagents = noteToolUse(subagents, id, describeTool(e.tool as string, e as unknown as Record<string, unknown>))
        if (subagents !== before) void update($, subagentsVersionAtom, n => n + 1)
      } catch {}
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Each model request of a subagent: its model, effort and tokens.
  on('turn.step', async function* ($, e, next) {
    if (switchedOff) return yield* next(e)
    const r = yield* next(e)
    try {
      if (e.agentId) {
        const before = subagents
        const effort = e.effort === undefined ? '' : String(e.effort)
        subagents = noteTurnStep(subagents, e.agentId, e.model ?? '', effort, r.usage ?? null)
        if (subagents !== before) void update($, subagentsVersionAtom, n => n + 1)
      }
    } catch {}
    return r
  })

  // A subagent's loop ended.
  on('turn.complete', async ($, e, next) => {
    if (switchedOff) return next(e)
    const r = await next(e)
    try {
      if (e.agentId) {
        const before = subagents
        const failed = e.reason === 'error' || e.reason === 'refusal' || e.isAborted
        subagents = noteTurnComplete(subagents, e.agentId, failed, e.usage ?? null, await $.clock.now())
        if (subagents !== before) {
          void update($, subagentsVersionAtom, n => n + 1)
          if (subagentSessionId) void saveSubagents($, subagentSessionId, subagents)
        }
      }
    } catch {}
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (switchedOff) { const { Text } = $.ui.resolve(e); return <Text dimColor>Cerebro is off. Turn it on with /mods.</Text> }
    // A reloaded module instance has not seen session.start
    ensurePolling($)
    await read($, subagentsVersionAtom)
    await read($, quotaVersionAtom)
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // Svg draws on desktop, the editor and mobile; the terminal gets glyphs.
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? (els as { Svg: any }).Svg : null
    const runs = latestRuns
    const directCalls = latestDirectCalls
    const poll = await read($, pollAtom)
    const w = Math.max(20, (e.props.bodyColumns || 40) - 3)
    const runsDir = poll.runsDir || latestRunsDir
    const handoffsBlock =
      latestHandoffs.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>{'─'.repeat(w)}</Text>
          <Text bold>{`Handoffs · ${latestHandoffs.length}`}</Text>
          {latestHandoffs.map((handoff, i) => (
            <Button
              key={`handoff-${handoff.name}`}
              plain
              label={`${i + 1}  ${handoff.when}  ${handoff.title}`}
              onPress={async () => {
                await resumeHandoff($, handoff)
              }}
            />
          ))}
          <Text dimColor>Press one to put it in the prompt box, or type /cerebro resume [n].</Text>
        </Box>
      )

    if (runs.length === 0 && directCalls.length === 0 && subagents.length === 0) {
      let emptyContent
      if (poll.error !== '') {
        emptyContent = <Text color="red">{`poll error: ${poll.error}`}</Text>
      } else if (poll.at === 0) {
        emptyContent = <Text dimColor>{`Polling ${runsDir} ...`}</Text>
      } else if (poll.files > 0) {
        emptyContent = <Text dimColor>{`Saw ${poll.files} run files, reading...`}</Text>
      } else {
        emptyContent = <Text dimColor>No Cerebro run yet. Start one with mini_cerebro.py.</Text>
      }
      return (
        <Box flexDirection="column" width={w} marginLeft={1}>
          <Box flexDirection="row" gap={1} marginBottom={1}>
            {showGeminiCard(quotaFailing, !!latestQuota?.gemini) && (
              <QuotaCard
                title="Gemini used"
                fam={asUsed(latestQuota?.gemini ?? null)}
                nowMs={Date.now()}
                compact={w < 70}
                used
                Box={Box}
                Text={Text}
              />
            )}
            <QuotaCard
              title="Claude used"
              fam={latestClaude}
              nowMs={Date.now()}
              compact={w < 70}
              used
              Box={Box}
              Text={Text}
            />
          </Box>
          {emptyContent}
          {handoffsBlock}
        </Box>
      )
    }

    const total = sessionTokens(runs, directCalls, sessionStartMs)
    const sessionUsageText = formatUsage(sessionUsage(runs, sessionStartMs))
    const sessionRunCount = runs.filter(r => {
      const t = Date.parse(r.startedAt)
      return !Number.isNaN(t) && t >= sessionStartMs
    }).length

    const newestFinishedRun = runs.find(r => r.state !== 'live' || r.isStale)
    const newestFinishedRunId = newestFinishedRun?.runId ?? ''

    const runsLive = runs.some(r => r.state === 'live' && !r.isStale)
    const callsLive = directCalls.some(c => c.state === 'live')
    const subsLive = hasRunningBackground(subagents)

    const sections = [
      {
        key: 'runs',
        live: runsLive,
        present: runs.length > 0,
        render: (first: boolean) => {
          const content = runs.map((run, runIdx) => {
            // Stale runs are drawn as finished-unknown: dim '○', no running tasks
            const isStale = run.isStale
            let runSummaryChip
            if (isStale) {
              runSummaryChip = chip('○ stale', 'gray', Text)
            } else if (run.state === 'live') {
              runSummaryChip = chip('● running', 'yellow', Text)
            } else if (run.fail === 0) {
              runSummaryChip = chip(`✓ ${run.pass} passed`, 'green', Text)
            } else {
              runSummaryChip = chip(`✗ ${run.fail} failed`, 'red', Text)
            }

            const runningTasks = isStale ? [] : run.tasks.filter(t => t.status === 'running')
            const queuedTasks = isStale ? [] : run.tasks.filter(t => t.status === 'queued')
            const allFinished = isStale ? run.tasks : run.tasks.filter(isFinishedTask)

            const collapsed = isRunCollapsed(run, newestFinishedRunId, toggledRuns)

            const totalTasks = run.tasks.length
            const elapsedText = formatElapsed(run.elapsedS)

            return (
              <Box key={run.runId || `run-${runIdx}`} flexDirection="column" marginBottom={runIdx < runs.length - 1 ? 1 : 0}>
                {/* Header row */}
                <Box flexDirection="row" justifyContent="space-between">
                  <Text bold wrap="truncate-end">
                    {run.runName}
                  </Text>
                  {runSummaryChip}
                </Box>

                {/* Stat cards row */}
                {w >= 36 ? (
                  <Box flexDirection="row" gap={1} marginTop={1}>
                    <Box borderStyle="round" borderColor="gray" flexGrow={1} paddingX={1} flexDirection="column">
                      <Text dimColor>Tasks</Text>
                      <Text bold>{totalTasks}</Text>
                    </Box>
                    <Box borderStyle="round" borderColor="gray" flexGrow={1} paddingX={1} flexDirection="column">
                      <Text dimColor>Pass / Fail</Text>
                      <Text bold>{`${run.pass}/${run.fail}`}</Text>
                    </Box>
                    <Box borderStyle="round" borderColor="gray" flexGrow={1} paddingX={1} flexDirection="column">
                      <Text dimColor>Time</Text>
                      <Text bold>{elapsedText}</Text>
                    </Box>
                    {run.tokens > 0 && (
                      <Box borderStyle="round" borderColor="gray" flexGrow={1} paddingX={1} flexDirection="column">
                        <Text dimColor>Tokens</Text>
                        <Text bold>{formatTokens(run.tokens)}</Text>
                        {formatUsage(run.usage) !== '' && (
                          <Text dimColor wrap="truncate-end">{formatUsage(run.usage)}</Text>
                        )}
                      </Box>
                    )}
                  </Box>
                ) : (
                  <Text dimColor wrap="truncate-end">
                    {`${totalTasks} tasks · ${run.pass} pass · ${run.fail} fail · ${elapsedText}`}
                  </Text>
                )}

                {/* Section Running */}
                {runningTasks.length > 0 && (
                  <Box flexDirection="column" marginTop={1}>
                    <Text dimColor>{`Running · ${runningTasks.length}`}</Text>
                    {runningTasks.map((task, i) => (
                      <AgyCard key={`agy-task-${task.key}`} item={agyItemFromTask(task, i)} width={w} tick={Math.floor(Date.now() / 600)} Box={Box} Text={Text} Svg={Svg} />
                    ))}
                  </Box>
                )}

                {/* Rule line between sections if both running and finished exist or rule before finished */}
                {runningTasks.length > 0 && (queuedTasks.length > 0 || allFinished.length > 0) && (
                  <Text dimColor>{'─'.repeat(w)}</Text>
                )}

                {/* Section Queued */}
                {queuedTasks.length > 0 && (
                  <Box flexDirection="column" marginTop={runningTasks.length > 0 ? 0 : 1}>
                    <Text dimColor>{`Queued · ${queuedTasks.length}`}</Text>
                    <Text dimColor wrap="wrap">
                      {queuedTasks.map(t => t.key).join(', ')}
                    </Text>
                  </Box>
                )}

                {/* Rule line between Queued and Finished */}
                {queuedTasks.length > 0 && allFinished.length > 0 && (
                  <Text dimColor>{'─'.repeat(w)}</Text>
                )}

                {/* Section Finished */}
                {allFinished.length > 0 && (
                  <Box flexDirection="column" marginTop={runningTasks.length > 0 || queuedTasks.length > 0 ? 0 : 1}>
                    <Button
                      plain
                      label={`${collapsed ? '▸' : '▾'} Finished · ${allFinished.length}`}
                      onPress={async () => {
                        toggleDoneCollapsed(run.runId)
                        const now = await $.clock.now()
                        await update($, pollAtom, prev => ({ ...prev, at: now }))
                      }}
                    />
                    {!collapsed && (
                      <Box flexDirection="column">
                        {allFinished.map((task, i) => (
                          <AgyCard key={`agy-task-${task.key}`} item={agyItemFromTask(task, runningTasks.length + i)} width={w} tick={Math.floor(Date.now() / 600)} Box={Box} Text={Text} Svg={Svg} />
                        ))}
                      </Box>
                    )}
                  </Box>
                )}
              </Box>
            )
          })
          return first ? content : <Box flexDirection="column" marginTop={1}>{content}</Box>
        },
      },
      {
        key: 'calls',
        live: callsLive,
        present: directCalls.length > 0,
        render: (first: boolean) => (
          <Box flexDirection="column" marginTop={first ? 0 : 1}>
            {!first && <Text dimColor>{'─'.repeat(w)}</Text>}
            {/* Header row */}
            <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
              <Text bold color={GEMINI}>Gemini subagents</Text>
              {directCalls.some(c => c.state === 'live')
                ? chip(`● ${directCalls.filter(c => c.state === 'live').length} live`, 'yellow', Text)
                : chip('○ idle', 'gray', Text)}
            </Box>

            {/* Direct call task blocks */}
            {directCalls.map((call, i) => (
              <AgyCard key={`agy-call-${call.id || i}`} item={agyItemFromCall(call, i)} width={w} tick={Math.floor(Date.now() / 600)} Box={Box} Text={Text} Svg={Svg} />
            ))}
          </Box>
        ),
      },
      {
        key: 'subs',
        live: subsLive,
        present: subagents.length > 0,
        render: (first: boolean) => (
          <Box marginTop={first ? 0 : 1} flexDirection="column">
            <SubagentCards list={subagents} width={w} nowMs={Date.now()} tick={Math.floor(Date.now() / 600)} Box={Box} Text={Text} Svg={Svg} />
          </Box>
        ),
      },
    ].filter(s => s.present)
    sections.sort((a, b) => Number(b.live) - Number(a.live))

    return (
      <Box flexDirection="column" width={w} marginLeft={1}>
        <Box flexDirection="row" gap={1} marginBottom={1}>
          <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
            <Text dimColor>Session tokens</Text>
            <Text bold>{total === 0 ? '0' : formatTokens(total)}</Text>
            {sessionUsageText !== '' && <Text dimColor wrap="truncate-end">{sessionUsageText}</Text>}
          </Box>
          {showGeminiCard(quotaFailing, !!latestQuota?.gemini) && (
            <QuotaCard
              title="Gemini used"
              fam={asUsed(latestQuota?.gemini ?? null)}
              nowMs={Date.now()}
              compact={w < 70}
              used
              Box={Box}
              Text={Text}
            />
          )}
          <QuotaCard
            title="Claude used"
            fam={latestClaude}
            nowMs={Date.now()}
            compact={w < 70}
            used
            Box={Box}
            Text={Text}
          />
          <Box borderStyle="round" borderColor="gray" borderDimColor paddingX={1} flexDirection="column">
            <Text dimColor>Runs</Text>
            <Text dimColor>{sessionRunCount}</Text>
          </Box>
          {subagents.length > 0 && (
            <Box borderStyle="round" borderColor="gray" borderDimColor paddingX={1} flexDirection="column">
              <Text dimColor>Claude tokens</Text>
              <Text dimColor>{formatTokens(subagentTokens(subagents)) || '0'}</Text>
            </Box>
          )}
        </Box>
        {sections.map((s, i) => (
          <Box key={s.key} flexDirection="column">
            {s.render(i === 0)}
          </Box>
        ))}
        {handoffsBlock}
        {runsDir ? <Text dimColor>{runsDir}</Text> : null}
      </Box>
    )
  })
}
