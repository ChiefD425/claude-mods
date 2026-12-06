import type { SubagentView } from '../types'

export const HUE_COUNT = 8

/** The first colour, counting on from list.length, that no running row wears; all 8 taken, list.length's own. */
export function pickHue(list: SubagentView[]): number {
  const used = new Set(list.filter(item => item.status === 'running' && typeof item.hue === 'number').map(item => item.hue! % HUE_COUNT))
  const start = list.length % HUE_COUNT
  for (let i = 0; i < HUE_COUNT; i += 1) {
    const h = (start + i) % HUE_COUNT
    if (!used.has(h)) return h
  }
  return start
}

export function describeTool(tool: string, args: Record<string, unknown>): string {
  function s(k: string): string {
    const v = args[k]
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  }
  function name(p: string): string {
    return p.split(/[\\/]/).filter(Boolean).pop() ?? ''
  }
  function cut(t: string, n: number): string {
    return t.length <= n ? t : t.slice(0, n - 1) + '…'
  }

  if (tool === 'Read') {
    return `Reading ${name(s('file_path')) || 'a file'}`
  }
  if (tool === 'Write') {
    return `Writing ${name(s('file_path')) || 'a file'}`
  }
  if (tool === 'Edit' || tool === 'MultiEdit') {
    return `Editing ${name(s('file_path')) || 'a file'}`
  }
  if (tool === 'NotebookEdit') {
    return `Editing ${name(s('notebook_path')) || 'a file'}`
  }
  if (tool === 'Grep' || tool === 'Glob') {
    const p = s('pattern')
    return p ? `Searching files for "${cut(p, 40)}"` : 'Searching files'
  }
  if (tool === 'Bash' || tool === 'PowerShell') {
    return `Running: ${s('description') || cut(s('command'), 60) || 'a command'}`
  }
  if (tool === 'WebSearch') {
    return `Searching the web: ${cut(s('query'), 60)}`
  }
  if (tool === 'WebFetch') {
    let host = ''
    try {
      host = new URL(s('url')).host
    } catch {}
    return `Opening ${host || 'a web page'}`
  }
  if (tool === 'Skill') {
    return `Using the ${s('skill') || 'a'} skill`
  }
  if (tool === 'Agent' || tool === 'Task') {
    return s('description') ? `Starting a subagent: ${s('description')}` : 'Starting a subagent'
  }
  if (tool.startsWith('mcp__')) {
    const raw = tool.slice(5)
    const idx = raw.indexOf('__')
    let server = idx === -1 ? raw : raw.slice(0, idx)
    const rest = idx === -1 ? '' : raw.slice(idx + 2)

    const pluginMatch = server.match(/^plugin_[^_]+_(.+)$/)
    if (pluginMatch && pluginMatch[1]) {
      server = pluginMatch[1]
    } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(server)) {
      server = 'connector'
    }

    const words = rest.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    return words ? `${server}: ${words}` : server
  }

  return `Using ${tool}`
}

export function linkSpawn(
  list: SubagentView[],
  agentId: string,
  description: string,
  subagentType: string,
  model: string,
  nowMs: number
): SubagentView[] {
  if (!agentId) {
    return list
  }

  const existingIdx = list.findIndex(item => item.agentId === agentId)
  if (existingIdx !== -1) {
    const existing = list[existingIdx]!
    if ((existing.model === 'inherit' || existing.model === '') && Boolean(model)) {
      const copy = [...list]
      copy[existingIdx] = { ...existing, model }
      return copy
    }
    return list
  }

  let bestMatchIdx = -1
  for (let i = 0; i < list.length; i++) {
    const item = list[i]!
    if (item.status === 'running' && item.agentId === '' && item.description === description) {
      if (bestMatchIdx === -1 || item.startedAtMs >= list[bestMatchIdx]!.startedAtMs) {
        bestMatchIdx = i
      }
    }
  }

  let pickedIdx = bestMatchIdx
  if (pickedIdx === -1) {
    for (let i = 0; i < list.length; i++) {
      const item = list[i]!
      if (item.status === 'running' && item.agentId === '' && item.description === '') {
        if (pickedIdx === -1 || item.startedAtMs >= list[pickedIdx]!.startedAtMs) {
          pickedIdx = i
        }
      }
    }
  }

  if (pickedIdx !== -1) {
    const target = list[pickedIdx]!
    const shouldUpdateModel = (target.model === 'inherit' || target.model === '') && Boolean(model)
    const copy = [...list]
    copy[pickedIdx] = {
      ...target,
      agentId,
      ...(shouldUpdateModel ? { model } : {}),
    }
    return copy
  }

  const newItem: SubagentView = {
    key: 'spawn-' + agentId,
    agentId,
    description: description || 'Subagent',
    type: subagentType || 'subagent',
    model: model || 'inherit',
    background: false,
    status: 'running',
    startedAtMs: nowMs,
    endedAtMs: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    toolUses: 0,
    hue: pickHue(list),
  }
  return [...list, newItem]
}

export function noteToolUse(list: SubagentView[], agentId: string, line: string): SubagentView[] {
  if (!agentId) {
    return list
  }
  const idx = list.findIndex(item => item.agentId === agentId && item.status === 'running')
  if (idx === -1) {
    return list
  }
  const target = list[idx]!
  const copy = [...list]
  copy[idx] = {
    ...target,
    steps: (target.steps ?? 0) + 1,
    now: line,
    recent: [...(target.recent ?? []), line].slice(-4),
  }
  return copy
}

export function noteTurnStep(
  list: SubagentView[],
  agentId: string,
  model: string,
  effort: string,
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens: number
    cache_creation_input_tokens: number
  } | null
): SubagentView[] {
  if (!agentId) {
    return list
  }
  const idx = list.findIndex(item => item.agentId === agentId && item.status === 'running')
  if (idx === -1) {
    return list
  }
  const target = list[idx]!
  const sum = usage
    ? (usage.input_tokens || 0) +
      (usage.output_tokens || 0) +
      (usage.cache_read_input_tokens || 0) +
      (usage.cache_creation_input_tokens || 0)
    : 0

  const copy = [...list]
  copy[idx] = {
    ...target,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(sum > 0 ? { liveTokens: sum } : {}),
  }
  return copy
}

export function noteTurnComplete(
  list: SubagentView[],
  agentId: string,
  failed: boolean,
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens: number
    cache_creation_input_tokens: number
  } | null,
  nowMs: number
): SubagentView[] {
  if (!agentId) {
    return list
  }
  const idx = list.findIndex(item => item.agentId === agentId && item.status === 'running')
  if (idx === -1) {
    return list
  }
  const target = list[idx]!
  const sum = usage
    ? (usage.input_tokens || 0) +
      (usage.output_tokens || 0) +
      (usage.cache_read_input_tokens || 0) +
      (usage.cache_creation_input_tokens || 0)
    : 0

  let tokens = target.tokens
  if (tokens <= 0) {
    if ((target.liveTokens ?? 0) > 0) {
      tokens = target.liveTokens!
    } else if (usage && sum > 0) {
      tokens = sum
    }
  }

  let input = target.input
  let output = target.output
  let cacheRead = target.cacheRead
  if (usage && target.input === 0) {
    input = usage.input_tokens || 0
    output = usage.output_tokens || 0
    cacheRead = usage.cache_read_input_tokens || 0
  }

  const copy = [...list]
  copy[idx] = {
    ...target,
    status: failed ? 'failed' : 'completed',
    endedAtMs: nowMs,
    now: '',
    tokens,
    input,
    output,
    cacheRead,
  }
  return copy
}

export function recordStart(
  list: SubagentView[],
  e: {
    description?: string
    subagent_type?: string
    model?: string
    run_in_background?: boolean
    tool_use_id?: string
  },
  nowMs: number
): SubagentView[] {
  const item: SubagentView = {
    key: e.tool_use_id ?? `agent-${nowMs}-${list.length}`,
    agentId: '',
    description: e.description ?? '',
    type: e.subagent_type ?? 'general-purpose',
    model: e.model ?? 'inherit',
    background: Boolean(e.run_in_background),
    status: 'running',
    startedAtMs: nowMs,
    endedAtMs: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    toolUses: 0,
    hue: pickHue(list),
  }
  return [...list, item]
}

export function recordFinish(
  list: SubagentView[],
  key: string,
  outcome: unknown,
  nowMs: number
): SubagentView[] {
  const idx = list.findIndex(item => item.key === key)
  if (idx === -1) {
    return list
  }
  const item = list[idx]!
  const o = outcome as any
  let updated: SubagentView

  if (o && (o.deny != null || o.isError === true)) {
    updated = {
      ...item,
      status: 'failed',
      endedAtMs: nowMs,
    }
  } else if (typeof o?.result?.totalTokens === 'number') {
    const res = o.result
    updated = {
      ...item,
      status: 'completed',
      endedAtMs: nowMs,
      agentId: typeof res.agentId === 'string' ? res.agentId : item.agentId,
      model: typeof res.resolvedModel === 'string' ? res.resolvedModel : item.model,
      type: typeof res.agentType === 'string' ? res.agentType : item.type,
      tokens: res.totalTokens,
      input: typeof res.usage?.input_tokens === 'number' ? res.usage.input_tokens : 0,
      output: typeof res.usage?.output_tokens === 'number' ? res.usage.output_tokens : 0,
      cacheRead: typeof res.usage?.cache_read_input_tokens === 'number' ? res.usage.cache_read_input_tokens : 0,
      toolUses: typeof res.totalToolUseCount === 'number' ? res.totalToolUseCount : 0,
    }
  } else {
    const agentId = typeof o?.result?.agentId === 'string' ? o.result.agentId : item.agentId
    updated = {
      ...item,
      agentId,
    }
  }

  const nextList = [...list]
  nextList[idx] = updated
  return nextList
}

export function applyAgentList(
  list: SubagentView[],
  infos: { id: string; status: string }[],
  nowMs: number
): SubagentView[] {
  const infoMap = new Map<string, string>()
  for (const info of infos) {
    infoMap.set(info.id, info.status)
  }

  return list.map(item => {
    if (item.status !== 'running') {
      return item
    }

    if (item.agentId && infoMap.has(item.agentId)) {
      const status = infoMap.get(item.agentId)!
      if (status === 'completed' || status === 'failed' || status === 'killed') {
        return {
          ...item,
          status,
          endedAtMs: nowMs,
        }
      }
      return item
    }

    if (item.background && (!item.agentId || !infoMap.has(item.agentId))) {
      if (nowMs - item.startedAtMs > 10 * 60 * 1000) {
        return {
          ...item,
          status: 'completed',
          endedAtMs: nowMs,
        }
      }
    }

    return item
  })
}

export function subagentTokens(list: SubagentView[]): number {
  let total = 0
  for (const item of list) {
    if (typeof item.tokens === 'number' && item.tokens > 0) {
      total += item.tokens
    }
  }
  return total
}

export function hasRunningBackground(list: SubagentView[]): boolean {
  return list.some(item => item.background && item.status === 'running')
}

export function formatTokens(n: number): string {
  if (n <= 0) return ''
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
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

function getStatusMark(status: SubagentView['status']): { mark: string; color: string } {
  switch (status) {
    case 'running':
      return { mark: '●', color: 'yellow' }
    case 'completed':
      return { mark: '✓', color: 'green' }
    case 'failed':
      return { mark: '✗', color: 'red' }
    case 'killed':
      return { mark: '○', color: 'gray' }
    default:
      return { mark: '●', color: 'yellow' }
  }
}

export function SubagentSection(props: {
  list: SubagentView[]
  w: number
  nowMs: number
  Box: any
  Text: any
}) {
  const { list, nowMs, Box, Text } = props
  if (!list || list.length === 0) {
    return null
  }

  const runningCount = list.filter(item => item.status === 'running').length
  const sorted = [...list].sort((a, b) => b.startedAtMs - a.startedAtMs)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold>Claude subagents</Text>
        {runningCount > 0 ? <Text dimColor>{`${runningCount} running`}</Text> : null}
      </Box>
      {sorted.map(item => {
        const { mark, color } = getStatusMark(item.status)
        const elapsedMs = Math.max(0, (item.endedAtMs || nowMs) - item.startedAtMs)
        const dur = formatElapsed(elapsedMs / 1000)
        let line3 = dur
        if (item.tokens > 0) {
          line3 += ` · ${formatTokens(item.tokens)} tok`
        } else if ((item.liveTokens ?? 0) > 0) {
          line3 += ` · ~${formatTokens(item.liveTokens!)} tok`
        }
        if ((item.steps ?? 0) > 0) {
          line3 += ` · ${item.steps} step${item.steps === 1 ? '' : 's'}`
        }
        if (item.background) {
          line3 += ' · bg'
        }

        return (
          <Box key={item.key} flexDirection="column">
            <Text>
              <Text color={color}>{mark}</Text>
              {` ${item.type} · ${item.model}`}
              {item.effort ? ` · ${item.effort}` : ''}
            </Text>
            <Text dimColor wrap="truncate-end">
              {item.description}
            </Text>
            {item.status === 'running' && Boolean(item.now) && (
              <Text color="yellow" wrap="truncate-end">{`→ ${item.now}`}</Text>
            )}
            <Text dimColor>{line3}</Text>
          </Box>
        )
      })}
    </Box>
  )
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

export async function loadSubagents($: any, sessionId: string): Promise<SubagentView[]> {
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

export async function saveSubagents(
  $: any,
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
