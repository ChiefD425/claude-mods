import { expect, test } from 'claude-code/testing'
import { agyItemFromCall, agyItemFromTask, agyModel } from './cards'
import { toTaskView } from './register'
import type { DirectCall, TaskView } from '../types'

const usage = { input: 0, output: 0, thinking: 0, cacheRead: 0 }
const task = (over: Partial<TaskView>): TaskView => ({
  key: 'arch', engine: 'agy', model: 'gemini-3.8-flash-low', status: 'running', attempts: 1,
  elapsedS: 65, timeoutS: 900, verdict: '', failNote: '', tokens: 0, usage, ...over,
})
const call = (over: Partial<DirectCall>): DirectCall => ({
  id: 'c1', state: 'live', head: 'Edit only. Add the arch', model: 'gemini-3.8-flash-medium',
  cwd: 'C:\\Users\\user\\swarms\\cerebro-arch\\arch', elapsedS: 42, inputTokens: 0, outputTokens: 0, ...over,
})

test('agyModel shortens Gemini and Claude ids', () => {
  expect(agyModel('gemini-3.8-flash-low')).toBe('Flash low')
  expect(agyModel('gemini-3.1-pro-high')).toBe('Pro high')
  expect(agyModel('gemini-4-argon-high')).toBe('Argon high')
  expect(agyModel('gemini-4-hydrogen-low')).toBe('Hydrogen low')
  expect(agyModel('gemini-4-neon-xhigh')).toBe('Neon xhigh')
  expect(agyModel('claude-sonnet-5-5-medium')).toBe('Sonnet 5.5')
  expect(agyModel('something-else')).toBe('something-else')
})

test('agyItemFromTask reads running, passed and failed tasks', () => {
  const running = agyItemFromTask(task({}), 0)
  expect(running.phase).toBe('working')
  expect(running.lead).toBe('Attempt 1 · running')
  expect(running.meta).toBe('1:05 / 15:00')
  expect(running.who).toBe('Flash low · agy')
  expect(running.hue).toBe(4)

  const passed = agyItemFromTask(task({ status: 'done', attempts: 2, tokens: 178681, elapsedS: 113 }), 1)
  expect(passed.phase).toBe('done')
  expect(passed.lead).toBe('Passed on attempt 2')
  expect(passed.meta).toBe('179k tokens · 1:53')
  expect(passed.hue).toBe(5)

  const failed = agyItemFromTask(task({ status: 'failed', failNote: 'check failed' }), 2)
  expect(failed.phase).toBe('failed')
  expect(failed.lead).toBe('Failed · check failed')
  expect(agyItemFromTask(task({ status: 'pass' }), 0).phase).toBe('done')
})

test('agyItemFromCall reads live, done, failed and lost calls', () => {
  const live = agyItemFromCall(call({}), 0)
  expect(live.phase).toBe('working')
  expect(live.lead).toBe('Running')
  expect(live.who).toBe('Flash medium · arch')
  expect(live.meta).toBe('0:42')
  const done = agyItemFromCall(call({ state: 'done', inputTokens: 1200, outputTokens: 300 }), 0)
  expect(done.lead).toBe('Done')
  expect(done.meta).toBe('2k tokens · 0:42')
  expect(agyItemFromCall(call({ state: 'fail' }), 0).phase).toBe('failed')
  expect(agyItemFromCall(call({ state: 'lost' }), 0).lead).toBe('Lost track of it')
  expect(agyItemFromCall(call({ head: '' }), 0).title).toBe('(no command)')
})

test('agyItemFromTask shows a lost task as stopped, not passed', () => {
  const item = agyItemFromTask(toTaskView({ key: 't1', status: 'lost', attempts: 1, elapsed_s: 25 }), 0)
  expect(item.phase).toBe('failed')
  expect(item.lead).toBe('Stopped · the runner exited before it finished')
})

