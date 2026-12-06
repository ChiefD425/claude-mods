import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import {
  applyAgentList,
  describeTool,
  hasRunningBackground,
  linkSpawn,
  loadSubagents,
  noteToolUse,
  noteTurnComplete,
  noteTurnStep,
  pickHue,
  recordFinish,
  recordStart,
  saveSubagents,
  subagentTokens,
} from './subagents'
import type { SubagentView } from '../types'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 24 },
  view: {},
}

test('recordStart then recordFinish with a foreground result', () => {
  const nowMs = 100_000
  const initial: SubagentView[] = []
  const started = recordStart(
    initial,
    {
      description: 'Review the guard',
      subagent_type: 'code-reviewer',
      model: 'inherit',
      tool_use_id: 'tool-call-1',
    },
    nowMs
  )

  expect(started.length).toBe(1)
  expect(started[0]?.key).toBe('tool-call-1')
  expect(started[0]?.status).toBe('running')

  const outcome = {
    result: {
      agentId: 'a1',
      totalTokens: 1234,
      usage: {
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_input_tokens: null,
      },
      totalToolUseCount: 7,
      resolvedModel: 'claude-sonnet-5-5',
    },
  }

  const finished = recordFinish(started, 'tool-call-1', outcome, nowMs + 5000)
  expect(finished.length).toBe(1)
  const item = finished[0]!
  expect(item.status).toBe('completed')
  expect(item.tokens).toBe(1234)
  expect(item.input).toBe(1000)
  expect(item.output).toBe(200)
  expect(item.cacheRead).toBe(0)
  expect(item.toolUses).toBe(7)
  expect(item.model).toBe('claude-sonnet-5-5')
  expect(item.endedAtMs).toBe(nowMs + 5000)
})

test('recordFinish with deny, background launch, and unknown key', () => {
  const nowMs = 100_000
  const started = recordStart(
    [],
    {
      description: 'Task',
      subagent_type: 'general-purpose',
      tool_use_id: 'call-x',
    },
    nowMs
  )

  // deny outcome -> failed
  const failed = recordFinish(started, 'call-x', { deny: 'User rejected' }, nowMs + 1000)
  expect(failed[0]?.status).toBe('failed')
  expect(failed[0]?.endedAtMs).toBe(nowMs + 1000)

  // background launch outcome -> running, agentId 'a1'
  const bgOutcome = { result: { agentId: 'a1' } }
  const bg = recordFinish(started, 'call-x', bgOutcome, nowMs + 1000)
  expect(bg[0]?.status).toBe('running')
  expect(bg[0]?.agentId).toBe('a1')

  // unknown key -> unchanged
  const unchanged = recordFinish(started, 'unknown-id', { deny: 'foo' }, nowMs + 1000)
  expect(unchanged).toEqual(started)
})

test('applyAgentList updates completed and times out old background subagents', () => {
  const nowMs = 1_000_000
  const list: SubagentView[] = [
    {
      key: 'k1',
      agentId: 'a1',
      description: 'Task 1',
      type: 'worker',
      model: 'haiku',
      background: false,
      status: 'running',
      startedAtMs: nowMs - 50_000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
    },
    {
      key: 'k2',
      agentId: 'a2',
      description: 'Task 2 (old bg)',
      type: 'worker',
      model: 'haiku',
      background: true,
      status: 'running',
      startedAtMs: nowMs - 11 * 60 * 1000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
    },
    {
      key: 'k3',
      agentId: 'a3',
      description: 'Task 3 (recent bg)',
      type: 'worker',
      model: 'haiku',
      background: true,
      status: 'running',
      startedAtMs: nowMs - 1 * 60 * 1000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
    },
  ]

  const infos = [{ id: 'a1', status: 'completed' }]
  const applied = applyAgentList(list, infos, nowMs)

  expect(applied[0]?.status).toBe('completed')
  expect(applied[0]?.endedAtMs).toBe(nowMs)

  // missing from infos and started 11 mins before -> completed
  expect(applied[1]?.status).toBe('completed')
  expect(applied[1]?.endedAtMs).toBe(nowMs)

  // missing from infos and started 1 min before -> still running
  expect(applied[2]?.status).toBe('running')
  expect(applied[2]?.endedAtMs).toBe(0)
})

test('subagentTokens and hasRunningBackground basics', () => {
  const list: SubagentView[] = [
    {
      key: 'k1',
      agentId: 'a1',
      description: '1',
      type: 't',
      model: 'm',
      background: false,
      status: 'completed',
      startedAtMs: 100,
      endedAtMs: 200,
      tokens: 150,
      input: 100,
      output: 50,
      cacheRead: 0,
      toolUses: 1,
    },
    {
      key: 'k2',
      agentId: 'a2',
      description: '2',
      type: 't',
      model: 'm',
      background: true,
      status: 'running',
      startedAtMs: 200,
      endedAtMs: 0,
      tokens: 250,
      input: 200,
      output: 50,
      cacheRead: 0,
      toolUses: 2,
    },
  ]

  expect(subagentTokens(list)).toBe(400)
  expect(hasRunningBackground(list)).toBe(true)

  const noBg: SubagentView[] = [
    { ...list[0]!, status: 'running', background: false },
    { ...list[1]!, status: 'completed', background: true },
  ]
  expect(hasRunningBackground(noBg)).toBe(false)
})

test('saveSubagents and loadSubagents round trip and trimming to 20 sessions', async () => {
  const storeData: Record<string, unknown> = {}
  const fake$ = {
    store: {
      get: async (k: string) => storeData[k],
      set: async (k: string, v: unknown) => {
        storeData[k] = JSON.parse(JSON.stringify(v))
      },
    },
  } as never

  // empty initially
  expect(await loadSubagents(fake$, 'sess-1')).toEqual([])

  const sampleList: SubagentView[] = [
    {
      key: 'k1',
      agentId: 'a1',
      description: 'd',
      type: 't',
      model: 'm',
      background: false,
      status: 'completed',
      startedAtMs: 1000,
      endedAtMs: 2000,
      tokens: 50,
      input: 40,
      output: 10,
      cacheRead: 0,
      toolUses: 1,
    },
  ]

  await saveSubagents(fake$, 'sess-1', sampleList)
  expect(await loadSubagents(fake$, 'sess-1')).toEqual(sampleList)

  // Save 25 sessions with increasing start times
  for (let i = 1; i <= 25; i++) {
    const sessionItems: SubagentView[] = [
      {
        ...sampleList[0]!,
        key: `k-${i}`,
        startedAtMs: i * 10_000,
      },
    ]
    await saveSubagents(fake$, `session-${i}`, sessionItems)
  }

  // Sessions 1..5 should be trimmed, sessions 6..25 should be retained (20 sessions)
  expect(await loadSubagents(fake$, 'session-1')).toEqual([])
  expect(await loadSubagents(fake$, 'session-5')).toEqual([])
  const s25 = await loadSubagents(fake$, 'session-25')
  expect(s25.length).toBe(1)
  expect(s25[0]?.key).toBe('k-25')
  const s6 = await loadSubagents(fake$, 'session-6')
  expect(s6.length).toBe(1)
  expect(s6[0]?.key).toBe('k-6')
})

test('Hook integration for Agent tool and Pane render', async ($, on) => {
  mock.clock(on)

  on('tool.call', async () => ({
    result: {
      agentId: 'a9',
      totalTokens: 500,
      totalToolUseCount: 2,
      totalDurationMs: 9000,
      usage: { input_tokens: 400, output_tokens: 100, cache_read_input_tokens: 50 },
    },
  }) as never)

  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })

  const outcome: any = await $.tool.call({
    tool: 'Agent',
    description: 'Review the guard',
    prompt: 'p',
    subagent_type: 'code-reviewer',
  } as never)

  expect(outcome?.deny).toBeUndefined()
  expect(outcome?.result?.totalTokens).toBe(500)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })

  expect(await ui.find({ text: /Claude subagents/ })).toBeDefined()
  expect(await ui.find({ text: /Review the guard/ })).toBeDefined()
  expect(await ui.find({ text: /code-reviewer/ })).toBeDefined()
})

test('describeTool covers files, search, commands, web, skills, subagents and MCP', () => {
  expect(describeTool('Read', { file_path: 'C:\\x\\register.tsx' })).toBe('Reading register.tsx')
  expect(describeTool('Edit', { file_path: '/a/b.ts' })).toBe('Editing b.ts')
  expect(describeTool('Grep', { pattern: 'agent\\.list' })).toBe('Searching files for "agent\\.list"')
  expect(describeTool('Bash', { command: 'git status', description: 'Show status' })).toBe('Running: Show status')
  expect(describeTool('WebFetch', { url: 'https://example.com/x' })).toBe('Opening example.com')
  expect(describeTool('WebFetch', { url: 'nope' })).toBe('Opening a web page')
  expect(describeTool('mcp__plugin_context-mode_context-mode__ctx_search', {})).toBe('context-mode: ctx search')
  expect(describeTool('mcp__61e30a11-1a94-484d-a6d8-adad57e1a775__search_threads', {})).toBe('connector: search threads')
  expect(describeTool('Frobnicate', {})).toBe('Using Frobnicate')
})

test('linkSpawn ties the newest matching Agent row and adds unknown spawns', () => {
  let list: SubagentView[] = []
  list = recordStart(list, { description: 'Review' }, 1000)
  list = recordStart(list, { description: 'Review' }, 2000)

  const afterA1 = linkSpawn(list, 'a1', 'Review', '', 'claude-sonnet-5-5', 3000)
  expect(afterA1.length).toBe(2)
  expect(afterA1[1]?.agentId).toBe('a1')
  expect(afterA1[1]?.model).toBe('claude-sonnet-5-5')
  expect(afterA1[0]?.agentId).toBe('')
  expect(afterA1[0]?.model).toBe('inherit')

  const afterA2 = linkSpawn(afterA1, 'a2', 'Review', '', 'claude-sonnet-5-5', 3000)
  expect(afterA2.length).toBe(2)
  expect(afterA2[0]?.agentId).toBe('a2')
  expect(afterA2[0]?.model).toBe('claude-sonnet-5-5')

  const afterA3 = linkSpawn(afterA2, 'a3', 'Other', 'Explore', '', 4000)
  expect(afterA3.length).toBe(3)
  const a3Item = afterA3[2]!
  expect(a3Item.key).toBe('spawn-a3')
  expect(a3Item.agentId).toBe('a3')
  expect(a3Item.type).toBe('Explore')
  expect(a3Item.status).toBe('running')

  const afterA3Again = linkSpawn(afterA3, 'a3', 'Other', 'Explore', '', 4000)
  expect(afterA3Again.length).toBe(3)
  expect(afterA3Again).toBe(afterA3)

  const emptyAgent = linkSpawn(afterA3, '', 'Other', 'Explore', '', 4000)
  expect(emptyAgent).toBe(afterA3)
})

test('noteToolUse and noteTurnStep update only running rows they know', () => {
  let list: SubagentView[] = [
    {
      key: 'k1',
      agentId: 'a1',
      description: 'd',
      type: 't',
      model: 'haiku',
      background: false,
      status: 'running',
      startedAtMs: 1000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
    },
  ]

  let updated = noteToolUse(list, 'a1', 'Reading foo.ts')
  updated = noteToolUse(updated, 'a1', 'Reading bar.ts')
  expect(updated[0]?.steps).toBe(2)
  expect(updated[0]?.now).toBe('Reading bar.ts')

  const stepped = noteTurnStep(updated, 'a1', 'claude-opus-5-5', 'high', {
    input_tokens: 100,
    output_tokens: 20,
    cache_read_input_tokens: 50,
    cache_creation_input_tokens: 30,
  })
  expect(stepped[0]?.effort).toBe('high')
  expect(stepped[0]?.model).toBe('claude-opus-5-5')
  expect(stepped[0]?.liveTokens).toBe(200)

  const stepped2 = noteTurnStep(stepped, 'a1', '', '', {
    input_tokens: 2,
    output_tokens: 98,
    cache_read_input_tokens: 150,
    cache_creation_input_tokens: 50,
  })
  expect(stepped2[0]?.liveTokens).toBe(300)
  const stepped3 = noteTurnStep(stepped2, 'a1', '', '', null)
  expect(stepped3[0]?.liveTokens).toBe(300)
  expect(stepped3[0]?.model).toBe('claude-opus-5-5')

  const unknown = noteToolUse(stepped, 'unknown', 'Reading bar.ts')
  expect(unknown).toBe(stepped)
  const unknownStep = noteTurnStep(stepped, 'unknown', 'm', 'low', null)
  expect(unknownStep).toBe(stepped)

  const completedList: SubagentView[] = [{ ...stepped[0]!, status: 'completed' }]
  const noop = noteToolUse(completedList, 'a1', 'Reading bar.ts')
  expect(noop).toBe(completedList)
})

test('noteTurnComplete finishes a background row with usage or live tokens', () => {
  const row1: SubagentView = {
    key: 'k1',
    agentId: 'a1',
    description: 'd1',
    type: 't',
    model: 'haiku',
    background: true,
    status: 'running',
    startedAtMs: 1000,
    endedAtMs: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    toolUses: 0,
    liveTokens: 200,
    now: 'Doing stuff',
  }

  const finished1 = noteTurnComplete(
    [row1],
    'a1',
    false,
    {
      input_tokens: 400,
      output_tokens: 100,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    2000
  )
  expect(finished1[0]?.status).toBe('completed')
  expect(finished1[0]?.tokens).toBe(200)
  expect(finished1[0]?.input).toBe(400)
  expect(finished1[0]?.output).toBe(100)
  expect(finished1[0]?.endedAtMs).toBe(2000)
  expect(finished1[0]?.now).toBe('')

  const row3: SubagentView = {
    ...row1,
    key: 'k3',
    agentId: 'a3',
    liveTokens: 0,
  }
  const finished3 = noteTurnComplete(
    [row3],
    'a3',
    false,
    {
      input_tokens: 400,
      output_tokens: 100,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    2000
  )
  expect(finished3[0]?.tokens).toBe(500)

  const row2: SubagentView = {
    key: 'k2',
    agentId: 'a2',
    description: 'd2',
    type: 't',
    model: 'haiku',
    background: true,
    status: 'running',
    startedAtMs: 1000,
    endedAtMs: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    toolUses: 0,
    liveTokens: 200,
    now: 'Doing stuff',
  }

  const finished2 = noteTurnComplete([row2], 'a2', true, null, 3000)
  expect(finished2[0]?.status).toBe('failed')
  expect(finished2[0]?.tokens).toBe(200)
  expect(finished2[0]?.endedAtMs).toBe(3000)
  expect(finished2[0]?.now).toBe('')
})

test('Live subagent hooks draw the current step in the pane', async ($, on) => {
  mock.clock(on)

  on('agent.spawn', async () => ({ agentId: 'z1', model: 'claude-sonnet-5-5' }) as never)
  on('tool.call', async () => ({ result: 'ok' }) as never)

  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })

  await $.agent.spawn({ prompt: 'p', description: 'Port helper desk' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/r/subagents.tsx', agentId: 'z1' } as never)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })

  expect(await ui.find({ text: /Port helper desk/ })).toBeDefined()
  expect(await ui.find({ text: /Reading subagents\.tsx/ })).toBeDefined()
  expect(await ui.find({ text: /Step 1 · Reading subagents\.tsx/ })).toBeDefined()
})

test('live tokens match the Agent tool on a real two-request run', () => {
  let list = recordStart([], { description: 'Live row probe', subagent_type: 'Explore', run_in_background: true }, 1000)
  list = linkSpawn(list, 'p1', 'Live row probe', 'Explore', 'claude-haiku-5-5', 1000)
  list = noteTurnStep(list, 'p1', 'claude-haiku-5-5', 'medium', {
    input_tokens: 2,
    cache_creation_input_tokens: 61700,
    cache_read_input_tokens: 0,
    output_tokens: 589,
  })
  expect(list[0]?.liveTokens).toBe(62291)
  list = noteTurnStep(list, 'p1', 'claude-haiku-5-5', 'medium', {
    input_tokens: 2,
    cache_creation_input_tokens: 8766,
    cache_read_input_tokens: 61700,
    output_tokens: 612,
  })
  expect(list[0]?.liveTokens).toBe(71080)
  list = noteTurnComplete(list, 'p1', false, null, 2000)
  expect(list[0]?.tokens).toBe(71080)
})

test('pickHue skips colours that running rows wear', () => {
  expect(pickHue([])).toBe(0)

  let list = recordStart([], { description: 'First' }, 1000)
  expect(list[0]?.hue).toBe(0)
  list = recordStart(list, { description: 'Second' }, 1001)
  expect(list[1]?.hue).toBe(1)
  list = recordStart(list, { description: 'Third' }, 1002)
  expect(list[2]?.hue).toBe(2)

  const eightRunning: SubagentView[] = Array.from({ length: 8 }, (_, i) => ({
    key: `k${i}`,
    agentId: `a${i}`,
    description: `d${i}`,
    type: 't',
    model: 'm',
    background: false,
    status: 'running',
    startedAtMs: 1000 + i,
    endedAtMs: 0,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    toolUses: 0,
    hue: i,
  }))
  expect(pickHue(eightRunning)).toBe(0)

  const twoRows: SubagentView[] = [
    {
      key: 'r1',
      agentId: 'a1',
      description: 'd1',
      type: 't',
      model: 'm',
      background: false,
      status: 'running',
      startedAtMs: 1000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
      hue: 2,
    },
    {
      key: 'r2',
      agentId: 'a2',
      description: 'd2',
      type: 't',
      model: 'm',
      background: false,
      status: 'completed',
      startedAtMs: 1000,
      endedAtMs: 2000,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
      hue: 3,
    },
  ]
  expect(pickHue(twoRows)).toBe(3)
})

test('linkSpawn gives an appended row a colour and leaves linked rows alone', () => {
  let list = recordStart([], { description: 'A' }, 1000)
  expect(list[0]?.hue).toBe(0)
  list = linkSpawn(list, 'x1', 'A', '', '', 2000)
  expect(list[0]?.hue).toBe(0)
  list = linkSpawn(list, 'x2', 'Other', 'Explore', '', 3000)
  expect(list.length).toBe(2)
  expect(list[1]?.hue).toBe(1)
})

test('noteToolUse keeps the last four lines', () => {
  let list: SubagentView[] = [
    {
      key: 'k1',
      agentId: 'a1',
      description: 'd1',
      type: 't',
      model: 'm',
      background: false,
      status: 'running',
      startedAtMs: 1000,
      endedAtMs: 0,
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      toolUses: 0,
    },
  ]

  list = noteToolUse(list, 'a1', 'L1')
  list = noteToolUse(list, 'a1', 'L2')
  list = noteToolUse(list, 'a1', 'L3')
  list = noteToolUse(list, 'a1', 'L4')
  list = noteToolUse(list, 'a1', 'L5')

  expect(list[0]?.recent).toEqual(['L2', 'L3', 'L4', 'L5'])
  expect(list[0]?.now).toBe('L5')
  expect(list[0]?.steps).toBe(5)
})
