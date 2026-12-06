import { expect, test } from 'claude-code/testing'
import { handoffTitle, newestHandoffs, parseHandoffName, parseResumeArgs, resumePrompt } from './handoffs'

test('parseHandoffName reads stamp and a dashed project', () => {
  expect(parseHandoffName('2026-11-09-1113-spare-s4xaGI-2a9c53f6.md')).toEqual({
    name: '2026-11-09-1113-spare-s4xaGI-2a9c53f6.md',
    when: '11-09 11:13',
    project: 'spare-s4xaGI',
  })
  expect(parseHandoffName('notes.md')).toBeNull()
  expect(parseHandoffName('2026-11-09-1113-host-2a9c53f6.txt')).toBeNull()
})

test('newestHandoffs sorts newest first, drops strangers, honours the limit', () => {
  const names = [
    '2026-11-09-1113-a-11111111.md',
    'README.md',
    '2026-11-12-1447-host-3d234ea0.md',
    '2026-11-10-1625-host-fab8ee2d.md',
  ]
  expect(newestHandoffs(names, 2).map(h => h.name)).toEqual([
    '2026-11-12-1447-host-3d234ea0.md',
    '2026-11-10-1625-host-fab8ee2d.md',
  ])
  expect(newestHandoffs(names, 0)).toEqual([])
  expect(newestHandoffs([], 4)).toEqual([])
})

test('handoffTitle takes the Session Handoff heading, else the first line', () => {
  expect(handoffTitle('# Session Handoff: Bramble review\n\n## Where it started\n')).toBe('Bramble review')
  expect(handoffTitle('\r\n## Something else\r\nbody')).toBe('Something else')
  expect(handoffTitle('')).toBe('(untitled)')
  expect(handoffTitle('# Session Handoff: ' + 'x'.repeat(80))).toBe('x'.repeat(59) + '…')
})

test('resumePrompt matches the cache-keeper wording', () => {
  expect(resumePrompt('C:/h/a.md', '\n# Session Handoff: T\nbody\n')).toBe(
    'Handoff from my previous session (saved at C:/h/a.md):\n\n# Session Handoff: T\nbody',
  )
})

test('parseResumeArgs', () => {
  expect(parseResumeArgs('')).toBeNull()
  expect(parseResumeArgs('show')).toBeNull()
  expect(parseResumeArgs('resume')).toBe(0)
  expect(parseResumeArgs('  RESUME  ')).toBe(0)
  expect(parseResumeArgs('resume 2')).toBe(2)
  expect(parseResumeArgs('resume 0')).toBe(-1)
  expect(parseResumeArgs('resume x')).toBe(-1)
  expect(parseResumeArgs('resume 1 2')).toBe(-1)
})
