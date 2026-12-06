import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import { SESSION_START } from './register'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
}

test('swarm tasks draw as agy cards with arches', async ($, on) => {
  mock.store(on, {})
  mock.env(on, { USERPROFILE: 'C:/Users/user', OS: 'Windows_NT' })
  const clock = mock.clock(on)
  const run = {
    run_id: 'run-arch',
    run_name: 'Arch run',
    state: 'live',
    started_at: new Date(SESSION_START + 1000).toISOString(),
    elapsed_s: 70,
    pass: 1,
    fail: 0,
    finished: false,
    tokens: 78000,
    tasks: [
      { key: 'arch-live', engine: 'agy', model: 'gemini-3.8-flash-medium', status: 'running', attempts: 1, elapsed_s: 65, timeout_s: 900, verdict: '', check_output_tail: [] },
      { key: 'arch-done', engine: 'agy', model: 'gemini-3.8-flash-low', status: 'done', attempts: 2, elapsed_s: 32, timeout_s: 900, verdict: 'PASS', tokens: 77746, check_output_tail: [] },
    ],
  }
  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: [{ name: 'run-arch.json', mtimeMs: SESSION_START + 2000 }] }))
  on('fs.read', async () => ({ value: JSON.stringify(run) }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))

  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)
  const ui = await $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: paneProps })
  const text = JSON.stringify(await ui.drawn())

  expect(text).toContain('arch-live')
  expect(text).toContain('Flash medium · agy')
  expect(text).toContain('arch-done')
  expect(text).toContain('Passed on attempt 2')
  expect(text.includes('▟▘▝▙') || text.includes('▗▛▜▖')).toBe(true)
  expect(text).not.toContain('try 1 ·')
})
