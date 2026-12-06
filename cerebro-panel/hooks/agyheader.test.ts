import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import { SESSION_START } from './register'
import { GEMINI } from './cards'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
}

test('direct agy calls sit under a Gemini-coloured "Gemini subagents" header', async ($, on) => {
  mock.store(on, {})
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  const clock = mock.clock(on)
  const jsonl = [
    JSON.stringify({ ev: 'start', id: 'g1', pid: 11, ts: SESSION_START + 1000, model: 'gemini-4-hydrogen-medium', cwd: '/home/user/proj', head: 'direct spec' }),
    JSON.stringify({ ev: 'end', id: 'g1', ts: SESSION_START + 20000, status: 0, ok: true, inputTokens: 1000, outputTokens: 200 }),
  ].join('\n')
  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: [] }))
  on('fs.read', async (_$, e) => ({ value: String(e.path).endsWith('agy-calls.jsonl') ? jsonl : '' }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)
  const ui = await $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: paneProps })
  const text = JSON.stringify(await ui.drawn())
  expect(text).toContain(`"props":{"bold":true,"color":"${GEMINI}"},"children":["Gemini subagents"]`)
  expect(text).not.toContain('agy · direct')
})
