import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import { nextQuotaPollAt, QUOTA_POLL_MS, QUOTA_RETRY_MS, shouldPollQuota, showGeminiCard } from './quota'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 80,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
}

test('nextQuotaPollAt backs off only when agy fails and no quota is held', () => {
  expect(nextQuotaPollAt(1000, true, false)).toBe(1000)
  expect(nextQuotaPollAt(1000, true, true)).toBe(1000)
  expect(nextQuotaPollAt(1000, false, true)).toBe(1000)
  const backoff = nextQuotaPollAt(1000, false, false)
  expect(backoff).toBe(1000 + QUOTA_RETRY_MS - QUOTA_POLL_MS)
  expect(shouldPollQuota(backoff, 1000 + QUOTA_POLL_MS, false)).toBe(false)
  expect(shouldPollQuota(backoff, 1000 + QUOTA_RETRY_MS, false)).toBe(true)
})

test('showGeminiCard hides the card only when agy is failing and no Gemini quota is held', () => {
  expect(showGeminiCard(false, false)).toBe(true)
  expect(showGeminiCard(false, true)).toBe(true)
  expect(showGeminiCard(true, true)).toBe(true)
  expect(showGeminiCard(true, false)).toBe(false)
})

test('without agy installed the pane still draws and hides the Gemini card', async ($, on) => {
  mock.store(on, {})
  mock.env(on, { USERPROFILE: '/home/user', OS: 'Linux' })
  const clock = mock.clock(on)
  on('ui.panes', async () => ({ value: [] }))
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('fs.list', async () => ({ value: [] }))
  on('fs.read', async () => ({ value: '' }))
  on('process.run', async (_$, e) => {
    if (e.argv[0] === 'agy') throw new Error('spawn agy ENOENT')
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  await $.command.run({ command: 'cerebro' })
  await clock.advance(2100)
  const ui = await $.ui.mount({ plugin: 'cerebro-panel', surface: 'terminal', component: 'Pane', requestId: 'cerebro-runs', props: paneProps })
  const text = JSON.stringify(await ui.drawn())
  expect(text).toContain('Claude used')
  expect(text).not.toContain('Gemini used')
})
