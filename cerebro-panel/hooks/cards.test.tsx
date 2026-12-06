import { expect, mock, test } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'
import {
  cardBarSvg,
  cardBarText,
  clockTime,
  crab,
  petSvg,
  shortModel,
  tokenText,
} from './cards'

const paneProps: RenderPropsOf['Pane'] = {
  title: 'Cerebro',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 24 },
  view: {},
}

test("petSvg draws a crab in the subagent's colour, cached", () => {
  const s0 = petSvg(0, 0)
  expect(s0).toContain('#dc2626')
  expect(s0).toContain('<svg')
  expect(petSvg(0, 0)).toBe(s0)
  expect(petSvg(5, 3)).toContain('#2563eb')
  expect(crab(3).body.length).toBeGreaterThan(crab(0).body.length - 4)
  expect(crab(2).eyes.length).toBe(2)
})

test('cardBarSvg sweeps while working and fills when done', () => {
  const workingSvg = cardBarSvg('working', '#2563eb', 200, 1)
  expect(workingSvg).toContain('class="mv"')
  const doneSvg = cardBarSvg('done', '#2563eb', 200, 1)
  expect(doneSvg).not.toContain('class="mv"')
  const failedSvg = cardBarSvg('failed', '#2563eb', 200, 1)
  expect(failedSvg).toContain('#dc2626')
})

test('cardBarText fills the width', () => {
  const w = 20
  for (const tick of [0, 7, 30]) {
    const parts = cardBarText('working', w, tick, 0)
    const sumLen = parts[0].length + parts[1].length + parts[2].length
    expect(sumLen).toBe(w)
  }
  expect(cardBarText('done', 20, 0, 0)).toEqual(['', '█'.repeat(20), ''])
})

test('shortModel, tokenText and clockTime', () => {
  expect(shortModel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(shortModel('haiku')).toBe('Haiku')
  expect(shortModel('gemini-x')).toBe('gemini-x')

  expect(tokenText(999)).toBe('999')
  expect(tokenText(71080)).toBe('71k')
  expect(tokenText(1_500_000)).toBe('1.5M')

  expect(clockTime(102_000)).toBe('1:42')
  expect(clockTime(3_723_000)).toBe('1:02:03')
})

test('the terminal pane draws running and finished cards', async ($, on) => {
  mock.clock(on)

  on('tool.call', async ($, e) => {
    if ((e as { tool: string }).tool === 'Agent') {
      return {
        result: {
          agentId: 'a2',
          totalTokens: 312000,
          totalToolUseCount: 9,
          usage: { input_tokens: 300000, output_tokens: 12000, cache_read_input_tokens: 0 },
        },
      } as never
    }
    return { result: 'ok' } as never
  })
  on('agent.spawn', async () => ({ agentId: 'a1', model: 'claude-opus-5-5' }) as never)

  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })

  // Finished: a foreground Agent call ends with its totals.
  await $.tool.call({ tool: 'Agent', description: 'Research', prompt: 'p', subagent_type: 'Explore' } as never)
  // Running: a spawn, then three tool calls inside it.
  await $.agent.spawn({ prompt: 'p', description: 'Thumbnails', subagentType: 'general-purpose' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/w/top-5.md', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Grep', pattern: 'hook', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Write', file_path: '/w/thumbnails.md', agentId: 'a1' } as never)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: { ...paneProps, bodyColumns: 60 },
  })

  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('Claude subagents')
  expect(drawn).toContain('Running · ')
  expect(drawn).toContain('Finished · ')
  expect(drawn).toContain('Thumbnails')
  expect(drawn).toContain('Step 3 · Writing thumbnails.md')
  expect(drawn).toContain('Reading top-5.md')
  expect(drawn).toContain('Opus 5.5')
  expect(drawn).toContain('Research')
  expect(drawn).toContain('312k tokens')
  expect(drawn).toContain('Done · ')
  const hasCrabGlyph = drawn.includes('▟█▙') || drawn.includes('▜█▛')
  expect(hasCrabGlyph).toBe(true)
  expect(drawn).not.toContain('<svg')
})

test('the desktop pane draws crab and bar images', async ($, on) => {
  mock.clock(on)

  on('tool.call', async ($, e) => {
    if ((e as { tool: string }).tool === 'Agent') {
      return {
        result: {
          agentId: 'b2',
          totalTokens: 312000,
          totalToolUseCount: 9,
          usage: { input_tokens: 300000, output_tokens: 12000, cache_read_input_tokens: 0 },
        },
      } as never
    }
    return { result: 'ok' } as never
  })
  on('agent.spawn', async () => ({ agentId: 'b1', model: 'claude-opus-5-5' }) as never)

  on('state.get', async ($, e, next) => {
    if (e.key === 'poll') {
      return { value: { value: { at: Date.now(), files: 0, error: '' }, version: 1 } }
    }
    return next(e)
  })

  await $.tool.call({ tool: 'Agent', description: 'Research Desktop', prompt: 'p', subagent_type: 'Explore' } as never)
  await $.agent.spawn({ prompt: 'p', description: 'Thumbnails Desktop', subagentType: 'general-purpose' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/w/top-5.md', agentId: 'b1' } as never)
  await $.tool.call({ tool: 'Grep', pattern: 'hook', agentId: 'b1' } as never)
  await $.tool.call({ tool: 'Write', file_path: '/w/thumbnails.md', agentId: 'b1' } as never)

  const ui = await $.ui.mount({
    plugin: 'cerebro-panel',
    surface: 'desktop',
    component: 'Pane',
    requestId: 'cerebro-runs',
    props: { ...paneProps, bodyColumns: 60 },
  })

  const drawn = JSON.stringify(await ui.drawn())
  expect(drawn).toContain('<svg')
  expect(drawn).toContain('shape-rendering')
  expect(drawn).toContain('mv')
})
