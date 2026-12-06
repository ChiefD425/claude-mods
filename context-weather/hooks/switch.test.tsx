import { expect, mock, test } from 'claude-code/testing'

// switches.json says the mod is off. The engine hands fs hooks a resolved path, so match its end.
const isSwitches = (path: string) => path.endsWith('switches.json')

test('context-weather steps aside when the switchboard turns it off', async ($, on) => {
  mock.clock(on)
  on('env.get', async ($, e, next) => (e.name === 'USERPROFILE' ? { value: 'C:/Users/t' } : next(e)))
  on('fs.exists', async ($, e, next) => (isSwitches(e.path) ? { value: true } : next(e)))
  on('fs.read', async ($, e, next) => (isSwitches(e.path) ? { value: '{ "context-weather": false }' } : next(e)))
  on('session.start', async () => ({ cwd: 'C:/w' }) as never)
  on('session.usage', async () => ({ value: { context: { tokens: 50000, percent: 25, window: 200000 } } }) as never)
  on('turn.complete', async () => ({ text: '' }) as never)
  on('ui.render', ($, e) => h($.ui.resolve(e).Text, {}, 'BOTTOM') as never)
  await $.session.start({ cwd: 'C:/w' } as never)
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'end_turn' } as never)
  const band = await $.ui.mount({ plugin: 'context-weather', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 100 } as never })
  const text = JSON.stringify(await band.drawn())
  expect(text).toContain('BOTTOM')
  expect(text).not.toContain('25%')
})
