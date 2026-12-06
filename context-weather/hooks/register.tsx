import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Reading } from '../types'

// The /mods switchboard: "context-weather": false in ~/.claude/mods/switches.json turns this mod off in every chat.
let switchedOff = false
let switchWatch: { cancel: () => void } | null = null

async function readSwitch($: EngineInterface): Promise<void> {
  try {
    const home = ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/\\/g, '/')
    const path = `${home}/.claude/mods/switches.json`
    if (!home || !(await $.fs.exists(path))) {
      switchedOff = false
      return
    }
    const json = JSON.parse(String(await $.fs.read(path))) as Record<string, unknown> | null
    switchedOff = !!json && typeof json === 'object' && json['context-weather'] === false
  } catch {
    switchedOff = false
  }
}

function watchSwitch($: EngineInterface): void {
  switchWatch ??= $.clock.every(3000, () => {
    void readSwitch($)
  })
}

const now = atom({ plugin: 'context-weather', key: 'now' } as const, null)
const history = atom({ plugin: 'context-weather', key: 'history' } as const, [])

const BARS = '▁▂▃▄▅▆▇█'
const TURNS = 12

const weather = (p: number) =>
  p >= 90 ? { word: 'Compact soon', color: 'red' }
  : p >= 75 ? { word: 'Storm', color: 'red' }
  : p >= 55 ? { word: 'Showers', color: 'yellow' }
  : p >= 30 ? { word: 'Cloudy', color: 'cyan' }
  : { word: 'Clear', color: 'green' }

const bar = (p: number) => BARS[Math.min(7, Math.max(0, Math.round((p / 100) * 7)))]
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : `${n}`)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await readSwitch($)
    watchSwitch($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (switchedOff) return next(e)
    const { context } = await $.session.usage()

    if (context.tokens !== undefined && context.percent !== undefined) {
      const reading: Reading = { percent: context.percent, tokens: context.tokens, window: context.window }
      await update($, now, () => reading)
      await update($, history, h => [...h, reading.percent].slice(-TURNS))
    }

    return next(e)
  })

  // One short row. cache-keeper's band above already shows the context size, so this
  // adds only the weather, the percent of the window and the trend.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (switchedOff) return next(e)
    const reading = await read($, now)

    if (e.props.hasSurvey || reading === null) {
      return next(e)
    }

    const turns = await read($, history)
    const { word, color } = weather(reading.percent)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text bold color={color}>{word}</Text>
        <Text> {reading.percent}% of {k(reading.window)} · </Text>
        <Text color={color}>{turns.map(bar).join('')}</Text>
        <Text dimColor> last {turns.length}</Text>
      </Box>
    )
  })
}
