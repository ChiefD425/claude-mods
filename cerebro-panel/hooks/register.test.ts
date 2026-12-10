import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import {
  AGY_DISPATCH,
  SESSION_START,
  buildDirectCalls,
  formatTokens,
  formatUsage,
  isDoneCollapsedFor,
  isFinishedTask,
  isRunCollapsed,
  parseEtime,
  resolveSessionStart,
  selectSessionRuns,
  sessionTokens,
  sessionUsage,
  setQuotaForTest,
  setModuleStateForTest,
  toRunView,
  toTaskView,
  toUsage,
  toggleDoneCollapsed,
} from './register'
import { formatReset, parseQuota } from './quota'
import type { DirectCall, RunView, TaskView } from '../types'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 40,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 24 },
  view: {},
}

test('mounts cerebro-runs pane with no run in state and draws empty message', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })
  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })
  const textNode = await ui.find({ text: /No Cerebro run yet/ })
  expect(textNode?.text).toContain('No Cerebro run yet. Start one with mini_cerebro.py.')
})

test('mounts cerebro-runs pane with poll error and draws error message', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: 'list: ENOENT' }, version: 1 } }
    }
    return next(e)
  })

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })

  const errorNode = await ui.find({ text: /poll error/ })
  expect(errorNode?.text).toMatch(/poll error/)
})

test('cerebro command starts polling without session.start', async ($, on) => {
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  const clock = mock.clock(on)
  let fsListAttempted = false
  let pollAtWritten = 0

  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))

  on('fs.list', async ($, e, next) => {
    fsListAttempted = true
    return next(e)
  })

  on('state.set', async ($, e, next) => {
    if (e.key === 'poll' && e.value && typeof (e.value as any).at === 'number') {
      pollAtWritten = (e.value as any).at
    }
    return next(e)
  })

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  expect(pollAtWritten > 0 || fsListAttempted).toBe(true)
})

test('parseEtime: plain digits', () => {
  expect(parseEtime('125')).toBe(125)
})

test('parseEtime: mm:ss', () => {
  expect(parseEtime('05:07')).toBe(307)
})

test('parseEtime: hh:mm:ss', () => {
  expect(parseEtime('1:02:03')).toBe(3723)
})

test('parseEtime: dd-hh:mm:ss', () => {
  expect(parseEtime('2-03:04:05')).toBe(183845)
})

test('parseEtime: garbage returns 0', () => {
  expect(parseEtime('garbage')).toBe(0)
})

test('buildDirectCalls: live bare agy row', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  200     1      45 /usr/bin/agy --model gemini-3.8-flash-high --print analyze codebase
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.state).toBe('live')
  expect(calls[0]?.id).toBe('ps-200')
  expect(calls[0]?.model).toBe('gemini-3.8-flash-high')
  expect(calls[0]?.head).toBe('analyze codebase')
  expect(calls[0]?.elapsedS).toBe(45)
})

test('buildDirectCalls: hides agy launched by Cerebro through the wrapper', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  100     1      60 python3 /opt/agy/scripts/mini_cerebro.py swarm.json
  200   100      45 node /home/user/agy/bin/agy-print.js --model gemini-4-hydrogen-low --print @spec.md
  300   200      44 /usr/bin/agy --model gemini-4-hydrogen-low --print @spec.md
`
  expect(buildDirectCalls(ps, '', 100000)).toEqual([])
})

test('buildDirectCalls: hides logged /quota polls', () => {
  const jsonl = [
    JSON.stringify({ ev: 'start', id: 'q1', pid: 1, ts: 1000, model: '', cwd: '/tmp', head: '/quota' }),
    JSON.stringify({ ev: 'end', id: 'q1', ts: 2000, ok: true }),
    JSON.stringify({ ev: 'start', id: 'q2', pid: 2, ts: 3000, model: '', cwd: '/tmp', head: ' /quota ' }),
  ].join('\n')
  expect(buildDirectCalls('  PID  PPID ELAPSED COMMAND\n', jsonl, 100000)).toEqual([])
})

test('buildDirectCalls: hides logged calls whose cwd is a Cerebro task dir', () => {
  const jsonl = [
    JSON.stringify({ ev: 'start', id: 'a', pid: 1, ts: '2026-11-19T05:00:00.000Z', model: 'gemini-4-hydrogen-low', cwd: '/w/run/fix-a', head: 'task a' }),
    JSON.stringify({ ev: 'end', id: 'a', ts: '2026-11-19T05:00:10.000Z', status: 0, ok: true, inputTokens: 1, outputTokens: 1 }),
    JSON.stringify({ ev: 'start', id: 'b', pid: 2, ts: '2026-11-19T05:00:00.000Z', model: 'gemini-4-hydrogen-low', cwd: '/home/user/x', head: 'direct b' }),
    JSON.stringify({ ev: 'end', id: 'b', ts: '2026-11-19T05:00:10.000Z', status: 0, ok: true, inputTokens: 1, outputTokens: 1 }),
  ].join('\n')
  const now = Date.parse('2026-11-19T05:01:00.000Z')
  const calls = buildDirectCalls('', jsonl, now, 0, new Set(['/w/run/fix-a']))
  expect(calls.map(c => c.id)).toEqual(['b'])
})

test('buildDirectCalls: etime-formatted row parses elapsedS', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  1234    1   01:30 /usr/bin/agy --model gemini-3.8-flash-high --print analyze codebase
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.elapsedS).toBe(90)
})

test('buildDirectCalls: cerebro-child agy row is excluded', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  500     1     120 python3 ./mini_cerebro.py /tmp/swarm.json
  501   500      30 /home/user/.local/bin/agy --model sonnet --print cerebro task
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(0)
})

test('buildDirectCalls: start with no end whose agy child is alive (live, merged once)', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  300     1      50 node /home/user/agy/bin/agy-print.js
  301   300      48 /home/user/.local/bin/agy --model flash-medium --print test prompt
`
  const jsonl = `{"ev":"start","id":"call-xyz","pid":300,"ts":90000,"model":"flash-medium","cwd":"/home/user/project","head":"test prompt"}`
  const calls = buildDirectCalls(ps, jsonl, 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.state).toBe('live')
  expect(calls[0]?.id).toBe('call-xyz')
  expect(calls[0]?.elapsedS).toBe(48)
  expect(calls[0]?.cwd).toBe('/home/user/project')
  expect(calls[0]?.head).toBe('test prompt')
})

test('buildDirectCalls: finished ok and finished failed pair', () => {
  const nowMs = 1_000_000
  const jsonl = `{"ev":"start","id":"call-ok","pid":401,"ts":950000,"model":"sonnet","cwd":"/home/user/app1","head":"ok task"}
{"ev":"end","id":"call-ok","ts":970000,"status":"completed","ok":true,"inputTokens":1200,"outputTokens":300}
{"ev":"start","id":"call-err","pid":402,"ts":960000,"model":"opus","cwd":"/home/user/app2","head":"err task"}
{"ev":"end","id":"call-err","ts":965000,"status":"failed","ok":false,"inputTokens":500,"outputTokens":50}
`
  const calls = buildDirectCalls('', jsonl, nowMs)
  expect(calls.length).toBe(2)
  // Most recent start first: call-err (ts 960000) then call-ok (ts 950000)
  expect(calls[0]?.id).toBe('call-err')
  expect(calls[0]?.state).toBe('fail')
  expect(calls[0]?.elapsedS).toBe(5)
  expect(calls[0]?.inputTokens).toBe(500)
  expect(calls[0]?.outputTokens).toBe(50)

  expect(calls[1]?.id).toBe('call-ok')
  expect(calls[1]?.state).toBe('done')
  expect(calls[1]?.elapsedS).toBe(20)
  expect(calls[1]?.inputTokens).toBe(1200)
  expect(calls[1]?.outputTokens).toBe(300)
})

test('buildDirectCalls: old start with no end and no child (lost)', () => {
  const nowMs = 200_000
  // start ts is 100_000 (age 100 s > 60 s, within 60 min)
  const jsonl = `{"ev":"start","id":"call-ghost","pid":999,"ts":100000,"model":"haiku","cwd":"/home/user","head":"disappeared task"}`
  const calls = buildDirectCalls('', jsonl, nowMs)
  expect(calls.length).toBe(1)
  expect(calls[0]?.id).toBe('call-ghost')
  expect(calls[0]?.state).toBe('lost')
  expect(calls[0]?.elapsedS).toBe(100)
})

test('buildDirectCalls: young start with no end and no child is ignored (< 60 s)', () => {
  const nowMs = 120_000
  // start ts is 100_000 (age 20 s <= 60 s)
  const jsonl = `{"ev":"start","id":"call-young","pid":888,"ts":100000,"model":"haiku","cwd":"/home/user","head":"young task"}`
  const calls = buildDirectCalls('', jsonl, nowMs)
  expect(calls.length).toBe(0)
})

test('buildDirectCalls: shim parent and child agy merges to exactly one live call', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  100     1      50 /bin/sh /home/user/.npm-global/bin/agy --model gemini-3.8-flash-low --print do the thing
  101   100      48 /home/user/.local/bin/agy --model gemini-3.8-flash-low --print do the thing
`
  const jsonl = `{"ev":"start","id":"call-shim","pid":100,"ts":90000,"model":"gemini-3.8-flash-low","cwd":"/home/user/project","head":"do the thing"}`
  const calls = buildDirectCalls(ps, jsonl, 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.state).toBe('live')
  expect(calls[0]?.id).toBe('call-shim')
  expect(calls[0]?.elapsedS).toBe(48)
})

test('formatTokens: boundaries', () => {
  expect(formatTokens(0)).toBe('')
  expect(formatTokens(999)).toBe('999')
  expect(formatTokens(1000)).toBe('1.0k')
  expect(formatTokens(160272)).toBe('160.3k')
  expect(formatTokens(1000000)).toBe('1.0M')
})

test('toRunView parses tokens on run and tasks', () => {
  const runJson = {
    run_id: 'run-1',
    run_name: 'test-run',
    state: 'done',
    tokens: 160272,
    tasks: [
      { key: 't1', tokens: 73257 },
      { key: 't2', tokens: 'invalid' },
      { key: 't3' },
    ],
  }
  const view = toRunView(runJson, 0, 0)
  expect(view.tokens).toBe(160272)
  expect(view.tasks[0]?.tokens).toBe(73257)
  expect(view.tasks[1]?.tokens).toBe(0)
  expect(view.tasks[2]?.tokens).toBe(0)
})

test('sessionTokens: runs before start excluded', () => {
  const sessionStart = 1_700_000_000_000
  const runs: RunView[] = [
    {
      runId: 'r-old',
      runName: 'old-run',
      state: 'finished',
      startedAt: new Date(sessionStart - 10_000).toISOString(),
      elapsedS: 10,
      pass: 1,
      fail: 0,
      isFinished: true,
      isStale: false,
      tasks: [],
      tokens: 5000,
    },
  ]
  expect(sessionTokens(runs, [], sessionStart)).toBe(0)
})

test('sessionTokens: runs after start included', () => {
  const sessionStart = 1_700_000_000_000
  const runs: RunView[] = [
    {
      runId: 'r-live',
      runName: 'live-run',
      state: 'live',
      startedAt: new Date(sessionStart).toISOString(),
      elapsedS: 5,
      pass: 0,
      fail: 0,
      isFinished: false,
      isStale: false,
      tasks: [],
      tokens: 2000,
    },
    {
      runId: 'r-done',
      runName: 'done-run',
      state: 'finished',
      startedAt: new Date(sessionStart + 30_000).toISOString(),
      elapsedS: 15,
      pass: 2,
      fail: 0,
      isFinished: true,
      isStale: false,
      tasks: [],
      tokens: 3500,
    },
  ]
  expect(sessionTokens(runs, [], sessionStart)).toBe(5500)
})

test('sessionTokens: direct calls added', () => {
  const sessionStart = 1_700_000_000_000
  const calls: DirectCall[] = [
    {
      id: 'call-1',
      state: 'done',
      head: 'task a',
      model: 'sonnet',
      cwd: '',
      elapsedS: 5,
      inputTokens: 1200,
      outputTokens: 300,
    },
    {
      id: 'call-2',
      state: 'live',
      head: 'task b',
      model: 'flash',
      cwd: '',
      elapsedS: 2,
      inputTokens: 400,
      outputTokens: 100,
    },
  ]
  expect(sessionTokens([], calls, sessionStart)).toBe(2000)
})

test('sessionTokens: runs before start excluded, runs after included, direct calls added', () => {
  const sessionStart = 1_700_000_000_000
  const runs: RunView[] = [
    {
      runId: 'r-old',
      runName: 'old-run',
      state: 'finished',
      startedAt: new Date(sessionStart - 5_000).toISOString(),
      elapsedS: 10,
      pass: 1,
      fail: 0,
      isFinished: true,
      isStale: false,
      tasks: [],
      tokens: 8000,
    },
    {
      runId: 'r-new',
      runName: 'new-run',
      state: 'live',
      startedAt: new Date(sessionStart + 5_000).toISOString(),
      elapsedS: 5,
      pass: 0,
      fail: 0,
      isFinished: false,
      isStale: false,
      tasks: [],
      tokens: 3000,
    },
  ]
  const calls: DirectCall[] = [
    {
      id: 'call-1',
      state: 'done',
      head: 'direct call',
      model: 'haiku',
      cwd: '',
      elapsedS: 3,
      inputTokens: 500,
      outputTokens: 200,
    },
  ]
  expect(sessionTokens(runs, calls, sessionStart)).toBe(3700)
})

test('collapsing run A leaves run B expanded', () => {
  const runA = { runId: 'run-a', state: 'live' } as RunView
  const runB = { runId: 'run-b', state: 'live' } as RunView

  setModuleStateForTest([runA, runB], [], false)
  expect(isDoneCollapsedFor('run-a')).toBe(false)
  expect(isDoneCollapsedFor('run-b')).toBe(false)

  toggleDoneCollapsed('run-a')
  expect(isDoneCollapsedFor('run-a')).toBe(true)
  expect(isDoneCollapsedFor('run-b')).toBe(false)
})

test('toggling run A twice restores it', () => {
  const runA = { runId: 'run-a', state: 'live' } as RunView

  setModuleStateForTest([runA], [], false)
  expect(isDoneCollapsedFor('run-a')).toBe(false)

  toggleDoneCollapsed('run-a')
  expect(isDoneCollapsedFor('run-a')).toBe(true)

  toggleDoneCollapsed('run-a')
  expect(isDoneCollapsedFor('run-a')).toBe(false)
})


test('setModuleStateForTest source compatibility with doneCollapsed', () => {
  const runA = { runId: 'run-a', state: 'live' } as RunView
  const runB = { runId: 'run-b', state: 'live' } as RunView

  setModuleStateForTest([runA, runB], [], true)
  expect(isDoneCollapsedFor('run-a')).toBe(true)
  expect(isDoneCollapsedFor('run-b')).toBe(true)

  setModuleStateForTest([runA, runB], [], false)
  expect(isDoneCollapsedFor('run-a')).toBe(false)
  expect(isDoneCollapsedFor('run-b')).toBe(false)
})

test('buildDirectCalls: Windows-format ps text containing quoted agy.exe row (live bare call, model and head parsed)', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  200     1      45 "C:\\Users\\user\\AppData\\Local\\agy\\bin\\agy.exe" --dangerously-skip-permissions --model gemini-3.8-flash-low --print do the thing
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.state).toBe('live')
  expect(calls[0]?.id).toBe('ps-200')
  expect(calls[0]?.model).toBe('gemini-3.8-flash-low')
  expect(calls[0]?.head).toBe('do the thing')
  expect(calls[0]?.elapsedS).toBe(45)
})

test('buildDirectCalls: Windows row whose parent row contains mini_cerebro.py is excluded', () => {
  const ps = `  PID  PPID ELAPSED COMMAND
  500     1     120 "C:\\Python311\\python.exe" C:\\Users\\user\\repo\\agy-cerebro\\mini_cerebro.py run
  501   500      30 "C:\\Users\\user\\AppData\\Local\\agy\\bin\\agy.exe" --model sonnet --print mini cerebro task
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(0)
})

test('buildDirectCalls: emitted Windows ps-text shape parses through buildDirectCalls', () => {
  const ps = `PID PPID ELAPSED_SECONDS COMMANDLINE
1234 567 42 "C:\\Users\\user\\AppData\\Local\\agy\\bin\\agy.exe" --model gemini-3.8-flash-high --print analyze codebase
`
  const calls = buildDirectCalls(ps, '', 100000)
  expect(calls.length).toBe(1)
  expect(calls[0]?.id).toBe('ps-1234')
  expect(calls[0]?.state).toBe('live')
  expect(calls[0]?.model).toBe('gemini-3.8-flash-high')
  expect(calls[0]?.head).toBe('analyze codebase')
  expect(calls[0]?.elapsedS).toBe(42)
})

test('buildDirectCalls: ISO-string timestamps, as the agy-print.js wrapper writes them', () => {
  const nowMs = Date.parse('2026-11-15T22:00:00.000Z')
  const jsonl = `{"ev":"start","id":"w-ok","pid":501,"ts":"2026-11-15T21:35:49.663Z","model":"gemini-4-hydrogen-medium","cwd":"/home/user/app","head":"spec a"}
{"ev":"end","id":"w-ok","ts":"2026-11-15T21:36:37.529Z","status":0,"ok":true,"inputTokens":44400,"outputTokens":7262}
{"ev":"start","id":"w-bad","pid":502,"ts":"2026-11-15T21:37:09.147Z","model":"gemini-4-hydrogen-low","cwd":"/home/user/x","head":"spec b"}
{"ev":"end","id":"w-bad","ts":"2026-11-15T21:37:21.743Z","status":1,"ok":false,"inputTokens":19491,"outputTokens":606}
`
  const calls = buildDirectCalls('', jsonl, nowMs)
  expect(calls.length).toBe(2)
  expect(calls[0]?.id).toBe('w-bad')
  expect(calls[0]?.state).toBe('fail')
  expect(calls[0]?.elapsedS).toBe(13)
  expect(calls[1]?.id).toBe('w-ok')
  expect(calls[1]?.state).toBe('done')
  expect(calls[1]?.elapsedS).toBe(48)
  expect(calls[1]?.inputTokens).toBe(44400)
})

test('mounts cerebro-runs pane with poll.at 0 and displays resolved runs dir in empty state', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: 0, files: 0, error: '', runsDir: 'C:/Users/user/.cerebro/runs' }, version: 1 } }
    }
    return next(e)
  })
  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })
  const textNode = await ui.find({ text: /Polling/ })
  expect(textNode?.text).toMatch(/Polling C:\/Users\/user\/\.cerebro\/runs \.\.\./)
})

test('polling records poll error when no home directory can be resolved', async ($, on) => {
  mock.env(on, {})
  const clock = mock.clock(on)
  let recordedError = ''

  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('state.set', async ($, e, next) => {
    if (e.key === 'poll' && e.value) {
      recordedError = (e.value as any).error ?? ''
    }
    return next(e)
  })

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  expect(recordedError).toMatch(/cannot resolve home directory/)
})

test('pollRuns executes powershell process command on Windows_NT', async ($, on) => {
  mock.env(on, { USERPROFILE: 'C:/Users/user', OS: 'Windows_NT' })
  const clock = mock.clock(on)
  let executedArgv: readonly string[] = []

  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: [] }))
  on('fs.read', async () => ({ value: '' }))
  on('process.run', async ($, e) => {
    executedArgv = e.argv
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  expect(executedArgv[0]).toBe('powershell')
  expect(executedArgv[1]).toBe('-NoProfile')
  expect(executedArgv[2]).toBe('-NonInteractive')
  expect(executedArgv[3]).toBe('-Command')
  expect(executedArgv[4]).toContain('Get-CimInstance Win32_Process')
})

test('isFinishedTask for running, queued, done, fail', () => {
  expect(isFinishedTask({ status: 'running' })).toBe(false)
  expect(isFinishedTask({ status: 'queued' })).toBe(false)
  expect(isFinishedTask({ status: 'done' })).toBe(true)
  expect(isFinishedTask({ status: 'fail' })).toBe(true)
})


test('mounts pane with live run containing queued tasks', async ($, on) => {
  mock.env(on, { USERPROFILE: 'C:/Users/user', OS: 'Windows_NT' })
  const clock = mock.clock(on)
  const now = 100_000

  const runJson = {
    run_id: 'live-run-mount',
    run_name: 'Live Mount Run',
    state: 'live',
    started_at: new Date(now).toISOString(),
    elapsed_s: 30,
    pass: 1,
    fail: 0,
    finished: false,
    tasks: [
      { key: 'task-run-1', engine: 'agy', model: 'gemini-3.8-flash', status: 'running', attempts: 1, elapsed_s: 5 },
      { key: 'task-run-2', engine: 'agy', model: 'gemini-3.8-flash', status: 'running', attempts: 1, elapsed_s: 3 },
      { key: 'task-queued-a', engine: 'agy', model: 'gemini-3.8-flash', status: 'queued', attempts: 0, elapsed_s: 0 },
      { key: 'task-queued-b', engine: 'agy', model: 'gemini-3.8-flash', status: 'queued', attempts: 0, elapsed_s: 0 },
      { key: 'task-queued-c', engine: 'agy', model: 'gemini-3.8-flash', status: 'queued', attempts: 0, elapsed_s: 0 },
      { key: 'task-done-1', engine: 'agy', model: 'gemini-3.8-flash', status: 'completed', attempts: 1, elapsed_s: 15, verdict: 'pass' },
    ],
    tokens: 50,
  }

  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({
    value: [{ name: 'run-mount.json', mtimeMs: now }],
  }))
  on('fs.read', async () => ({
    value: JSON.stringify(runJson),
  }))
  on('process.run', async () => ({
    value: { exitCode: 0, stdout: '', stderr: '' },
  }))

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: paneProps,
  })

  const queuedHeader = await ui.find({ text: /Queued · 3/ })
  expect(queuedHeader).toBeDefined()

  const queuedKeys = await ui.find({ text: /task-queued-a, task-queued-b, task-queued-c/ })
  expect(queuedKeys).toBeDefined()

  const finishedHeader = await ui.find({ text: /Finished · 1/ })
  expect(finishedHeader).toBeDefined()

  const finishedFour = await ui.find({ text: /Finished · 4/ })
  expect(finishedFour).toBeUndefined()
})

const exampleUsage = { input: 105788, output: 2309, thinking: 955, cacheRead: 129180 }
const zeroUsage = { input: 0, output: 0, thinking: 0, cacheRead: 0 }

test('toUsage: full object', () => {
  expect(toUsage({ input: 105788, output: 2309, thinking: 955, cache_read: 129180 })).toEqual(exampleUsage)
})

test('toUsage: missing fields are zero', () => {
  expect(toUsage({ input: 7, thinking: 3 })).toEqual({ input: 7, output: 0, thinking: 3, cacheRead: 0 })
})

test('toUsage: strings instead of numbers are zero', () => {
  expect(toUsage({ input: '5', output: '6', thinking: '7', cache_read: '8' })).toEqual(zeroUsage)
})

test('toUsage: null and non-objects give zeros', () => {
  expect(toUsage(null)).toEqual(zeroUsage)
  expect(toUsage(undefined)).toEqual(zeroUsage)
  expect(toUsage(42)).toEqual(zeroUsage)
})

test('formatUsage: all parts', () => {
  expect(formatUsage(exampleUsage)).toBe('in 105.8k · out 2.3k · think 955 · cache 129.2k')
})

test('formatUsage: zeros give empty string', () => {
  expect(formatUsage(zeroUsage)).toBe('')
})

test('formatUsage: only output', () => {
  expect(formatUsage({ ...zeroUsage, output: 500 })).toBe('out 500')
})

function usageRun(id: string, startedAtMs: number, usage: RunView['usage']): RunView {
  return {
    runId: id,
    runName: id,
    state: 'finished',
    startedAt: new Date(startedAtMs).toISOString(),
    elapsedS: 1,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 0,
    usage,
  }
}

test('sessionUsage: run before session start excluded', () => {
  const sessionStart = 1_700_000_000_000
  const runs = [usageRun('old', sessionStart - 10_000, exampleUsage)]
  expect(sessionUsage(runs, sessionStart)).toEqual(zeroUsage)
})

test('sessionUsage: two runs after start are summed', () => {
  const sessionStart = 1_700_000_000_000
  const runs = [
    usageRun('a', sessionStart, { input: 10, output: 20, thinking: 30, cacheRead: 40 }),
    usageRun('b', sessionStart + 5_000, { input: 1, output: 2, thinking: 3, cacheRead: 4 }),
    usageRun('old', sessionStart - 1, exampleUsage),
  ]
  expect(sessionUsage(runs, sessionStart)).toEqual({ input: 11, output: 22, thinking: 33, cacheRead: 44 })
})

test('mounts pane with run usage and draws the token split', async ($, on) => {
  mock.store(on, {})
  mock.env(on, { USERPROFILE: 'C:/Users/user', OS: 'Windows_NT' })
  const clock = mock.clock(on)
  const now = 100_000

  const runJson = {
    run_id: 'usage-run',
    run_name: 'Usage Run',
    state: 'finished',
    // No session id in the test kit, so the plugin's session starts when it loads, later than this file's SESSION_START: start the run from now.
    started_at: new Date(Date.now() + 1000).toISOString(),
    elapsed_s: 30,
    pass: 1,
    fail: 0,
    finished: true,
    tasks: [],
    tokens: 108097,
    usage: { input: 105788, output: 2309, thinking: 955, cache_read: 129180 },
  }

  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: [{ name: 'run-usage.json', mtimeMs: now }] }))
  on('fs.read', async () => ({ value: JSON.stringify(runJson) }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: { ...paneProps, bodyColumns: 80 },
  })

  expect(await ui.find({ text: /in 105\.8k/ })).toBeDefined()
  expect(await ui.find({ text: /think 955/ })).toBeDefined()
})

// The test kit's `$` drives the engine; resolveSessionStart takes a plugin's `$`, so it gets a fake with the
// three calls it makes.
function fakeSession$(startedAt: number) {
  const stored: Record<string, unknown> = {}
  return {
    session: { id: async () => 'sess-1', usage: async () => ({ startedAt }) },
    store: {
      get: async (k: string) => stored[k],
      set: async (k: string, v: unknown) => void (stored[k] = JSON.parse(JSON.stringify(v))),
    },
  } as never
}

test('resolveSessionStart keeps the first time per session', async () => {
  const fake = fakeSession$(0)
  expect(await resolveSessionStart(fake, 5000)).toBe(5000)
  // A restart or reload asks again later: the session still starts at its first sighting.
  expect(await resolveSessionStart(fake, 9000)).toBe(5000)
})

test('resolveSessionStart goes back to when the session began', async () => {
  expect(await resolveSessionStart(fakeSession$(1200), 5000)).toBe(1200)
})

test('resolveSessionStart falls back when the engine fails', async () => {
  const broken = { session: { id: async () => { throw new Error('no session') } } } as never
  expect(await resolveSessionStart(broken, 5000)).toBe(SESSION_START)
})

test('selectSessionRuns keeps every run of the session', () => {
  const sinceMs = 1_000_000
  const runs: RunView[] = []

  // 12 finished runs started at sinceMs+1..sinceMs+12 seconds
  for (let i = 1; i <= 12; i++) {
    runs.push({
      runId: `run-${i}`,
      runName: `Run ${i}`,
      state: 'finished',
      startedAt: new Date(sinceMs + i * 1000).toISOString(),
      elapsedS: 10,
      pass: 1,
      fail: 0,
      isFinished: true,
      isStale: false,
      tasks: [],
      tokens: 100,
    })
  }

  // 2 finished runs started before sinceMs
  runs.push({
    runId: 'run-old-1',
    runName: 'Old Run 1',
    state: 'finished',
    startedAt: new Date(sinceMs - 2000).toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 100,
  })
  runs.push({
    runId: 'run-old-2',
    runName: 'Old Run 2',
    state: 'finished',
    startedAt: new Date(sinceMs - 1000).toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 100,
  })

  // 1 live run started before sinceMs
  runs.push({
    runId: 'run-live',
    runName: 'Live Run',
    state: 'live',
    startedAt: new Date(sinceMs - 5000).toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: false,
    tasks: [],
    tokens: 100,
  })

  const result = selectSessionRuns(runs, sinceMs)
  expect(result.length).toBe(13)
  expect(result.some(r => r.runId === 'run-live')).toBe(true)
  expect(result.some(r => r.runId === 'run-old-1')).toBe(false)
  expect(result.some(r => r.runId === 'run-old-2')).toBe(false)

  // Live run first, then the rest newest started first
  expect(result[0]!.runId).toBe('run-live')
  for (let i = 1; i < result.length - 1; i++) {
    const curr = Date.parse(result[i]!.startedAt) || 0
    const next = Date.parse(result[i + 1]!.startedAt) || 0
    expect(curr).toBeGreaterThanOrEqual(next)
  }
})

test('selectSessionRuns puts live runs first', () => {
  const sinceMs = 1_000_000
  const a: RunView = {
    runId: 'A',
    runName: 'Run A',
    state: 'finished',
    startedAt: new Date(sinceMs + 12_000).toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 100,
  }
  const b: RunView = {
    runId: 'B',
    runName: 'Run B',
    state: 'live',
    startedAt: new Date(sinceMs + 10_000).toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: false,
    tasks: [],
    tokens: 100,
  }
  const c: RunView = {
    runId: 'C',
    runName: 'Run C',
    state: 'finished',
    startedAt: new Date(sinceMs + 11_000).toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 100,
  }

  const result = selectSessionRuns([a, b, c], sinceMs)
  expect(result.map(r => r.runId)).toEqual(['B', 'A', 'C'])
})

test('selectSessionRuns treats a stale live run as finished', () => {
  const sinceMs = 1_000_000
  const d: RunView = {
    runId: 'D',
    runName: 'Run D',
    state: 'live',
    startedAt: new Date(sinceMs + 13_000).toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: true,
    tasks: [],
    tokens: 100,
  }
  const e: RunView = {
    runId: 'E',
    runName: 'Run E',
    state: 'live',
    startedAt: new Date(sinceMs + 9_000).toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: false,
    tasks: [],
    tokens: 100,
  }
  const f: RunView = {
    runId: 'F',
    runName: 'Run F',
    state: 'finished',
    startedAt: new Date(sinceMs + 12_000).toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 100,
  }

  const result = selectSessionRuns([d, e, f], sinceMs)
  expect(result.map(r => r.runId)).toEqual(['E', 'D', 'F'])
})

test('isRunCollapsed defaults and toggles', () => {
  const liveRun: RunView = {
    runId: 'run-live',
    runName: 'Live Run',
    state: 'live',
    startedAt: new Date().toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: false,
    tasks: [],
    tokens: 0,
  }
  const newestFinishedRun: RunView = {
    runId: 'run-newest-finished',
    runName: 'Newest Finished Run',
    state: 'finished',
    startedAt: new Date().toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 0,
  }
  const otherFinishedRun: RunView = {
    runId: 'run-other-finished',
    runName: 'Other Finished Run',
    state: 'finished',
    startedAt: new Date().toISOString(),
    elapsedS: 10,
    pass: 1,
    fail: 0,
    isFinished: true,
    isStale: false,
    tasks: [],
    tokens: 0,
  }

  const toggled = new Set<string>()

  // live run -> false
  expect(isRunCollapsed(liveRun, newestFinishedRun.runId, toggled)).toBe(false)

  // finished run whose runId equals newestFinishedRunId -> false
  expect(isRunCollapsed(newestFinishedRun, newestFinishedRun.runId, toggled)).toBe(false)

  // another finished run -> true
  expect(isRunCollapsed(otherFinishedRun, newestFinishedRun.runId, toggled)).toBe(true)

  // with that other run's id in `toggled` -> false
  toggled.add(otherFinishedRun.runId)
  expect(isRunCollapsed(otherFinishedRun, newestFinishedRun.runId, toggled)).toBe(false)

  // with the newest run's id in `toggled` -> true
  toggled.clear()
  toggled.add(newestFinishedRun.runId)
  expect(isRunCollapsed(newestFinishedRun, newestFinishedRun.runId, toggled)).toBe(true)
})

test('pane lists all six finished runs', async ($, on) => {
  mock.store(on, {})
  mock.env(on, { USERPROFILE: 'C:/Users/user', OS: 'Windows_NT' })
  const clock = mock.clock(on)

  // Six finished runs of this session, Run 6 started last; read through the panel's own polling.
  const files = [1, 2, 3, 4, 5, 6].map(n => ({
    name: `run-${n}.json`,
    mtimeMs: Date.now() + n * 1000,
    json: {
      run_id: `run-${n}`,
      run_name: `Run ${n}`,
      state: 'finished',
      started_at: new Date(Date.now() + n * 1000).toISOString(),
      elapsed_s: 10,
      pass: 3,
      fail: 0,
      finished: true,
      tokens: 100,
      tasks: [1, 2, 3].map(t => ({ key: `r${n}-t${t}`, engine: 'agy', model: 'gemini-3.8-flash-medium',
        status: 'done', attempts: 1, elapsed_s: 5, timeout_s: 900, verdict: 'PASS', check_output_tail: [] })),
    },
  }))
  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: files.map(f => ({ name: f.name, mtimeMs: f.mtimeMs })) }))
  on('fs.read', async (_$, e) => ({ value: JSON.stringify(files.find(f => String(e.path).endsWith(f.name))!.json) }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: { ...paneProps, bodyColumns: 80 },
  })

  for (let n = 1; n <= 6; n++) {
    expect(await ui.find({ text: new RegExp(`Run ${n}`) }), `Run ${n}`).toBeDefined()
  }
  // The newest run starts expanded; older finished runs start collapsed to their cards.
  expect(await ui.find({ text: /r6-t1/ })).toBeDefined()
  expect(await ui.find({ text: /r1-t1/ })).toBeUndefined()
  expect(await ui.find({ text: /\+\d+ more/ })).toBeUndefined()
})

test('quota cards show reset times in a narrow pane', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })
  // The pane's own poll reads `agy /quota`: answer it with resets a few days out.
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const sample = [
    `Gemini Models\tWeekly Limit Remaining\t46%\t${iso(4)}`,
    `Gemini Models\tFive Hour Limit Remaining\t93%\t${iso(3)}`,
    `Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t19%\t${iso(3)}`,
  ].join('\n')
  on('process.run', async () => ({ value: { exitCode: 0, stdout: sample, stderr: '' } }))
  const expected = formatReset(parseQuota(sample)!.gemini.weekly!.resetAtMs, Date.now())

  const mount = () =>
    $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: { ...paneProps, bodyColumns: 50 } })
  const ui = await mount()
  await ui.drawn()
  await new Promise(r => setTimeout(r, 50))
  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('Gemini used')
  expect(drawn).toContain('7%')
  expect(drawn).not.toContain('93%')
  expect(drawn).toContain(expected)
  expect(drawn).not.toContain('Argon')
})

test('quota cards keep reset times inline in a wide pane', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })
  // The pane's own poll reads `agy /quota`: answer it with resets a few days out.
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const sample = [
    `Gemini Models\tWeekly Limit Remaining\t46%\t${iso(4)}`,
    `Gemini Models\tFive Hour Limit Remaining\t93%\t${iso(3)}`,
    `Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t19%\t${iso(3)}`,
  ].join('\n')
  on('process.run', async () => ({ value: { exitCode: 0, stdout: sample, stderr: '' } }))
  const expected = formatReset(parseQuota(sample)!.gemini.weekly!.resetAtMs, Date.now())

  const mount = () =>
    $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: { ...paneProps, bodyColumns: 120 } })
  const ui = await mount()
  await ui.drawn()
  await new Promise(r => setTimeout(r, 50))
  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('Gemini used')
  expect(drawn).toContain('7%')
  expect(drawn).not.toContain('93%')
  expect(drawn).toContain(expected)
  expect(drawn).not.toContain('Argon')
})

test('selectSessionRuns drops an attempt a newer file of the same run replaces', () => {
  const sinceMs = 1_000_000
  const run = (runId: string, offsetMs: number, state: string, isStale: boolean, tasks: [string, string][]): RunView => ({
    runId,
    runName: 'round',
    state,
    startedAt: new Date(sinceMs + offsetMs).toISOString(),
    elapsedS: 10,
    pass: 0,
    fail: 0,
    isFinished: state !== 'live',
    isStale,
    tasks: tasks.map(([key, status]) => toTaskView({ key, status })),
    tokens: 0,
  })
  const dead = run('dead', 1000, 'live', true, [['t1', 'running'], ['t2', 'running']])
  const retry = run('retry', 2000, 'finished', false, [['t1', 'fail'], ['t2', 'pass']])
  const other = run('other', 3000, 'finished', false, [['t3', 'pass']])
  expect(selectSessionRuns([dead, retry, other], sinceMs).map(r => r.runId)).toEqual(['other', 'retry'])
})

test('selectSessionRuns marks a stale run lost and hides stale runs from before the session', () => {
  const sinceMs = 1_000_000
  const run = (runId: string, offsetMs: number): RunView => ({
    runId,
    runName: runId,
    state: 'live',
    startedAt: new Date(sinceMs + offsetMs).toISOString(),
    elapsedS: 25,
    pass: 0,
    fail: 0,
    isFinished: false,
    isStale: true,
    tasks: [toTaskView({ key: 'a', status: 'running' }), toTaskView({ key: 'b', status: 'queued' }), toTaskView({ key: 'c', status: 'pass' })],
    tokens: 0,
  })
  const result = selectSessionRuns([run('in', 5000), run('before', -5000)], sinceMs)
  expect(result.map(r => r.runId)).toEqual(['in'])
  expect(result[0]!.tasks.map(t => t.status)).toEqual(['lost', 'lost', 'pass'])
})

test('session start opens the cerebro pane once', async ($, on) => {
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  mock.clock(on)
  let opened = 0
  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => {
    opened++
    return { value: { isPlaced: true } }
  })
  on('command.register', async () => ({ value: undefined }) as never)
  on('session.start', async () => ({ cwd: '/home/user/w' }) as never)
  await $.session.start({ cwd: '/home/user/w' } as never)
  expect(opened).toBe(1)
})

test('AGY_DISPATCH matches wrapper and bare agy print calls, not other commands', () => {
  expect(AGY_DISPATCH.test('timeout 580 node /home/user/agy/bin/agy-print.js --model x --print "@s.md" < /dev/null')).toBe(true)
  expect(AGY_DISPATCH.test('agy --model x --print "@s.md" < /dev/null')).toBe(true)
  expect(AGY_DISPATCH.test('git status')).toBe(false)
  expect(AGY_DISPATCH.test('agy models')).toBe(false)
})

test('a direct agy Bash call opens the pane once, and not again while it is open', async ($, on) => {
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  mock.clock(on)
  let opens = 0
  let open = false
  on('ui.panes', async () => ({ value: open ? [{ id: 'cerebro-runs' }] : [] }) as never)
  on('ui.open', async () => {
    opens += 1
    open = true
    return { value: { isPlaced: true } }
  })
  on('tool.call', async () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }) as never)
  await $.tool.call({ tool: 'Bash', command: 'node /home/user/agy/bin/agy-print.js --print "@s.md" < /dev/null' } as never)
  await $.tool.call({ tool: 'Bash', command: 'node /home/user/agy/bin/agy-print.js --print "@s.md" < /dev/null' } as never)
  expect(opens).toBe(1)
})

test('a non-agy Bash call does not open the pane', async ($, on) => {
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  mock.clock(on)
  let opens = 0
  on('ui.panes', async () => ({ value: [] }) as never)
  on('ui.open', async () => {
    opens += 1
    return { value: { isPlaced: true } }
  })
  on('tool.call', async () => ({ result: { stdout: 'ok', stderr: '', interrupted: false } }) as never)
  await $.tool.call({ tool: 'Bash', command: 'git status' } as never)
  expect(opens).toBe(0)
})

test('an Agent tool call opens the pane', async ($, on) => {
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  mock.clock(on)
  let opens = 0
  on('ui.panes', async () => ({ value: [] }) as never)
  on('ui.open', async () => {
    opens += 1
    return { value: { isPlaced: true } }
  })
  on('tool.call', async () => ({ result: { status: 'completed', content: [] } }) as never)
  await $.tool.call({ tool: 'Agent', description: 'Research', prompt: 'p', subagent_type: 'Explore' } as never)
  expect(opens).toBe(1)
})


