import { expect, test } from 'claude-code/testing'
import { buildSection, formatAge, parsePick, runPython, shouldCapture } from './register'

test('shouldCapture: answer -> true; reason: aborted -> false; agentId: a1 -> false; answer: whitespace -> false', () => {
  expect(shouldCapture({ reason: 'answer', answer: 'done' })).toBe(true)
  expect(shouldCapture({ reason: 'aborted', answer: 'done' })).toBe(false)
  expect(shouldCapture({ reason: 'answer', answer: 'done', agentId: 'a1' })).toBe(false)
  expect(shouldCapture({ reason: 'answer', answer: '   ' })).toBe(false)
})

test('parsePick: valid path and age -> object; empty, missing tab, non-integer -> null', () => {
  expect(parsePick('/x/y.md\t120\n')).toEqual({ path: '/x/y.md', ageSeconds: 120 })
  expect(parsePick('')).toBe(null)
  expect(parsePick('/x/y.md')).toBe(null)
  expect(parsePick('/x/y.md\tabc')).toBe(null)
  expect(parsePick('/x/y.md\t-5')).toBe(null)
})

test('formatAge: relative age formatting', () => {
  expect(formatAge(30)).toBe('moments ago')
  expect(formatAge(600)).toBe('10m ago')
  expect(formatAge(7200)).toBe('2h ago')
  expect(formatAge(172800)).toBe('2d ago')
})

test('buildSection: contains path, age, instruction disclaimer, and trimmed text', () => {
  const section = buildSection('/x/y.md', 7200, '   some text   \n')
  expect(section.includes('/x/y.md')).toBe(true)
  expect(section.includes('2h ago')).toBe(true)
  expect(section.includes('not an instruction')).toBe(true)
  expect(section.endsWith('some text')).toBe(true)
})

function fakeEngine(run: (exe: string) => { exitCode: number; stdout: string; stderr: string }) {
  const tried: string[] = []
  const $ = { process: { run: async (argv: string[]) => { tried.push(argv[0]!); return run(argv[0]!) } } }
  return { $: $ as never, tried }
}

test('runPython: falls back when python3 cannot launch or is the Store stub', async () => {
  const thrown = fakeEngine(exe => {
    if (exe === 'python3') throw new Error('spawn failed')
    return { exitCode: 0, stdout: 'ok', stderr: '' }
  })
  expect((await runPython(thrown.$, ['x.py'], { timeoutMs: 1 }))?.stdout).toBe('ok')
  expect(thrown.tried).toEqual(['python3', 'python'])

  const stub = fakeEngine(exe =>
    exe === 'py' ? { exitCode: 0, stdout: 'ok', stderr: '' } : { exitCode: 9009, stdout: '', stderr: 'Python was not found' },
  )
  expect((await runPython(stub.$, ['x.py'], { timeoutMs: 1 }))?.stdout).toBe('ok')
  expect(stub.tried).toEqual(['python3', 'python', 'py'])
})

test('runPython: a script error is returned, not retried; nothing launchable -> null', async () => {
  const failing = fakeEngine(() => ({ exitCode: 1, stdout: '', stderr: 'Traceback' }))
  expect((await runPython(failing.$, ['x.py'], { timeoutMs: 1 }))?.exitCode).toBe(1)
  expect(failing.tried).toEqual(['python3'])

  const none = fakeEngine(() => { throw new Error('ENOENT') })
  expect(await runPython(none.$, ['x.py'], { timeoutMs: 1 })).toBe(null)
})
