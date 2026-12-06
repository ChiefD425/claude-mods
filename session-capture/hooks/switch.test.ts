import { expect, mock, test } from 'claude-code/testing'

// switches.json says the mod is off. The engine hands fs hooks a resolved path, so match its end.
const isSwitches = (path: string) => path.endsWith('switches.json')

test('session-capture steps aside when the switchboard turns it off', async ($, on) => {
  mock.clock(on)
  on('env.get', async ($, e, next) => (e.name === 'USERPROFILE' ? { value: 'C:/Users/t' } : next(e)))
  on('fs.exists', async ($, e, next) => (isSwitches(e.path) ? { value: true } : next(e)))
  on('fs.read', async ($, e, next) => (isSwitches(e.path) ? { value: '{ "session-capture": false }' } : next(e)))
  on('command.register', async () => ({ value: undefined }) as never)
  on('session.start', async () => ({ cwd: 'C:/w' }) as never)
  await $.session.start({ cwd: 'C:/w' } as never)
  const r = await $.command.run({ command: 'handoff' } as never)
  expect(JSON.stringify(r)).toContain('is off')
})
