import { expect, mock, test } from 'claude-code/testing'

// switches.json says the mod is off. The engine hands fs hooks a resolved path, so match its end.
const isSwitches = (path: string) => path.endsWith('switches.json')

test('model-router steps aside when the switchboard turns it off', async ($, on) => {
  mock.clock(on)
  const logs: string[] = []
  on('env.get', async ($, e, next) => (e.name === 'USERPROFILE' ? { value: 'C:/Users/t' } : next(e)))
  on('fs.exists', async ($, e, next) => (isSwitches(e.path) ? { value: true } : next(e)))
  on('fs.read', async ($, e, next) => (isSwitches(e.path) ? { value: '{ "model-router": false }' } : next(e)))
  on('session.start', async () => ({ cwd: 'C:/w' }) as never)
  on('ui.log', async (_$, e) => (logs.push(String((e as { text?: unknown }).text ?? JSON.stringify(e))), {}) as never)
  on('turn.start', async (_$, e) => ({ turnId: (e as { turnId: string }).turnId }) as never)
  await $.session.start({ cwd: 'C:/w' } as never)
  // "security" is a high-stakes keyword: when on, the router logs a hard tier without asking a model.
  await $.turn.start({ turnId: 't1', text: 'review the security of the login flow' } as never)
  expect(logs.filter(l => l.includes('model-router'))).toEqual([])
})
