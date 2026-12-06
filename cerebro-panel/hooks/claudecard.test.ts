import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import { formatReset } from './quota'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 120,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
}

test('the quota row shows Claude limits as percent used with reset times', async ($, on) => {
  mock.clock(on)
  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))

  const resetsAt = new Date(Date.now() + 2 * 86_400_000).toISOString()
  await $.session.measure({
    context: {} as never,
    changed: ['rateLimits'],
    rateLimits: [
      { kind: 'five_hour', percentUsed: 30, resetsAt },
      { kind: 'seven_day', percentUsed: 94, resetsAt },
    ],
  } as never)

  const ui = await $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: paneProps })
  const text = JSON.stringify(await ui.drawn())
  expect(text).toContain('Claude used')
  expect(text).toContain('30%')
  expect(text).toContain('94%')
  expect(text).toContain(formatReset(Date.parse(resetsAt), Date.now()))
})
