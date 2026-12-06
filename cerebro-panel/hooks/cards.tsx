import type { DirectCall, SubagentView, TaskView } from '../types'

const ACCENT = '#d97757'
const GOOD = '#16a34a'
const BAD = '#dc2626'
const WARN = '#eab308'
export const GEMINI = '#60a5fa'
const INK = '#1c1917'
// Quarter circles read clearly on desktop fonts and in the terminal.
const SPIN = ['◐', '◓', '◑', '◒']
const PULSE = ['●∙∙', '∙●∙', '∙∙●', '∙●∙']
const HISTORY = 3
// Columns the pet takes beside a card; the Svg is 48 by 36 CSS pixels.
const PET_W = 8
const PET_PX_W = 48
const PET_PX_H = 36
const FRAMES = 4
const CELL = 3
const CARD_BAR_H = 10

// Eight body colours that are easy to tell apart and read on light and dark.
export const HUES: { name: string; color: string }[] = [
  { name: 'red', color: '#dc2626' },
  { name: 'orange', color: '#ea580c' },
  { name: 'yellow', color: '#eab308' },
  { name: 'green', color: '#16a34a' },
  { name: 'teal', color: '#0d9488' },
  { name: 'blue', color: '#2563eb' },
  { name: 'purple', color: '#9333ea' },
  { name: 'pink', color: '#db2777' },
]
const hueOf = (hue: number) => HUES[((hue % HUES.length) + HUES.length) % HUES.length]!

// Eyes and outline are the same on every pet.
const EYE = '#2b1d16'
const OUTLINE = '#2b1d16'

type Px = [x: number, y: number]
const span = (y: number, from: number, to: number): Px[] => Array.from({ length: to - from + 1 }, (_, i) => [from + i, y] as Px)

/**
 * One frame of the crab on a 16 by 12 grid. Frame 0 stands; 1 hops up a pixel with
 * its legs moved; 2 stands and blinks; 3 raises both claws.
 */
export function crab(frame: number): { body: Px[]; eyes: Px[] } {
  const dy = frame === 1 ? 0 : 1
  const clawsUp = frame === 3
  const body: Px[] = [
    ...span(1, 3, 12),
    ...span(2, 3, 12),
    ...span(3, 3, 12),
    ...(clawsUp ? span(4, 3, 12) : span(4, 1, 14)),
    ...(clawsUp ? span(5, 3, 12) : span(5, 1, 14)),
    ...span(6, 3, 12),
    ...span(7, 3, 12),
  ]
  if (clawsUp) body.push([1, 2], [2, 2], [1, 3], [2, 3], [13, 2], [14, 2], [13, 3], [14, 3])
  const legs = frame % 2 === 1 ? [3, 5, 10, 12] : [4, 6, 9, 11]
  for (const x of legs) body.push([x, 8], [x, 9])
  const eyes: Px[] = frame === 2 ? [[5, 4], [10, 4]] : [[5, 3], [5, 4], [10, 3], [10, 4]]
  const move = (p: Px): Px => [p[0], p[1] + dy]
  return { body: body.map(move), eyes: eyes.map(move) }
}

const petCache = new Map<string, string>()

export function petSvg(hue: number, frame: number) {
  const key = `${hue % HUES.length}:${frame}`
  const hit = petCache.get(key)
  if (hit) return hit
  const { body, eyes } = crab(frame)
  const fill = hueOf(hue).color
  const has = new Set(body.map(([x, y]) => `${x},${y}`))
  // A one-pixel outline round the body, so every colour reads on light and dark.
  const ring = new Set<string>()
  for (const [x, y] of body) {
    for (const [ax, ay] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as Px[]) {
      const k = `${ax},${ay}`
      if (!has.has(k)) ring.add(k)
    }
  }
  const rect = (x: number, y: number, c: string) => `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="${c}"/>`
  const parts = [
    ...[...ring].map(k => {
      const [x, y] = k.split(',').map(Number)
      return rect(x!, y!, OUTLINE)
    }),
    ...body.map(([x, y]) => rect(x, y, fill)),
    ...eyes.map(([x, y]) => rect(x, y, EYE)),
  ]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 13" width="${PET_PX_W}" height="${PET_PX_H}" shape-rendering="crispEdges">${parts.join('')}</svg>`
  petCache.set(key, svg)
  return svg
}

export type Phase = 'working' | 'done' | 'failed'

// Fixed noise, so the sparkles sit still between redraws and only their CSS twinkle moves.
const noise = (x: number, y: number) => {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return v - Math.floor(v)
}

/** Twinkle classes s0 to s3, out of phase; `slow` for a finished bar. */
const twinkleCss = (slow: boolean) =>
  `.s0,.s1,.s2,.s3{animation:tw ${slow ? 3.2 : 2.1}s ease-in-out infinite}` +
  `.s1{animation-duration:${slow ? 3.8 : 2.7}s;animation-delay:-.7s}.s2{animation-duration:${slow ? 4.4 : 1.8}s;animation-delay:-1.3s}` +
  `.s3{animation-duration:${slow ? 3.5 : 3.1}s;animation-delay:-.4s}` +
  `@keyframes tw{0%,100%{opacity:.95}50%{opacity:${slow ? 0.55 : 0.15}}}`

/** Dither squares over `w` by `h` pixels: sparse at the left, dense at the right. */
function sparkles(w: number, h: number, size: number, base: number, rise: number, salt = 0): string {
  const cols = Math.floor(w / CELL)
  const rows = Math.max(1, Math.floor(h / CELL))
  const out: string[] = []
  for (let c = 0; c < cols; c++) {
    const density = base + rise * Math.pow(c / Math.max(1, cols), 1.3)
    for (let r = 0; r < rows; r++) {
      if (noise(c + salt, r) < density) {
        out.push(`<rect class="s${Math.floor(noise(r, c + salt) * 4)}" x="${c * CELL + 0.5}" y="${r * CELL + (h - rows * CELL) / 2 + 0.5}" width="${size}" height="${size}"/>`)
      }
    }
  }
  return out.join('')
}

/**
 * One thick sparkle bar per subagent card. While it works a bright piece sweeps the track
 * (its length is not known); once over the whole bar fills and glows slowly. The drawing
 * depends only on the phase, so CSS moves it and redraws do not restart it.
 */
export function cardBarSvg(phase: Phase, color: string, W: number, seat: number): string {
  const id = `hdc${seat}`
  const H = CARD_BAR_H
  const fill = phase === 'failed' ? BAD : color
  const piece = Math.max(30, Math.round(W * 0.35))
  const working = phase === 'working'
  const body = working
    ? `<g class="mv"><rect width="${piece}" height="${H}" fill="url(#${id}-p)"/><g fill="#ffffff">${sparkles(piece, H, 1.6, 0.1, 0.35, seat * 11)}</g></g>`
    : `<rect width="${W}" height="${H}" fill="url(#${id}-g)"/><g fill="#ffffff">${sparkles(W, H, 1.6, 0.18, 0.3, seat * 11)}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
${twinkleCss(!working)}
.mv{animation:mv${seat} 1.8s ease-in-out infinite;animation-delay:-${(seat * 0.37) % 1.8}s}
@keyframes mv${seat}{from{transform:translateX(-${piece}px)}to{transform:translateX(${W}px)}}
@media (prefers-reduced-motion: reduce){.s0,.s1,.s2,.s3,.mv{animation:none}}
</style>
<defs>
<linearGradient id="${id}-g" x1="0" x2="1"><stop offset="0" stop-color="${fill}" stop-opacity=".55"/><stop offset="1" stop-color="${fill}"/></linearGradient>
<linearGradient id="${id}-p" x1="0" x2="1"><stop offset="0" stop-color="${fill}" stop-opacity="0"/><stop offset=".7" stop-color="${fill}"/><stop offset="1" stop-color="${fill}" stop-opacity=".9"/></linearGradient>
<clipPath id="${id}-c"><rect width="${W}" height="${H}" rx="${H / 2}"/></clipPath>
</defs>
<g clip-path="url(#${id}-c)">
<rect width="${W}" height="${H}" fill="${fill}" opacity=".16"/>
${body}
</g>
</svg>`
}

/** The terminal's bar: a piece sweeping a track while working, full when over. */
export function cardBarText(phase: Phase, w: number, tick: number, seat: number): [string, string, string] {
  if (phase !== 'working') return ['', '█'.repeat(w), '']
  const piece = Math.max(3, Math.floor(w / 4))
  const span = w + piece
  const head = ((tick + seat * 5 + piece) % span) - piece
  const from = Math.max(0, head)
  const to = Math.min(w, head + piece)
  return ['░'.repeat(from), '█'.repeat(Math.max(0, to - from)), '░'.repeat(w - Math.max(from, to))]
}

export function clockTime(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function tokenText(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** "claude-opus-5-5" reads "Opus 5.5"; "haiku" reads "Haiku". */
export function shortModel(model: string) {
  if (!model) return ''
  const hit = /(opus|sonnet|haiku|fable)(?:[-_ ](\d+))?(?:[-_.](\d+))?/i.exec(model)
  if (!hit) return model
  const fam = hit[1]![0]!.toUpperCase() + hit[1]!.slice(1).toLowerCase()
  return hit[2] ? `${fam} ${hit[2]}${hit[3] ? `.${hit[3]}` : ''}` : fam
}

const cut = (t: string, n: number) => (n <= 0 ? '' : t.length > n ? `${t.slice(0, Math.max(0, n - 1))}…` : t)

export const phaseOf = (item: SubagentView): Phase =>
  item.status === 'running' ? 'working' : item.status === 'completed' ? 'done' : 'failed'
export const hueFor = (item: SubagentView, index: number) => (typeof item.hue === 'number' ? item.hue : index)
export const tokensOf = (item: SubagentView) => (item.tokens > 0 ? item.tokens : item.liveTokens ?? 0)

interface Member {
  item: SubagentView
  seat: number
  hue: number
}

export function SubagentCards(props: {
  list: SubagentView[]
  width: number
  nowMs: number
  tick: number
  Box: any
  Text: any
  Svg: any | null
}) {
  const { Box, Text, Svg } = props
  if (!props.list || props.list.length === 0) return null

  const width = Math.max(32, props.width)
  const cw = width - 4 - PET_W

  const items: Member[] = props.list.map((item, seat) => ({
    item,
    seat,
    hue: hueFor(item, seat),
  }))

  const running = items
    .filter(m => m.item.status === 'running')
    .sort((a, b) => b.item.startedAtMs - a.item.startedAtMs)
  const finished = items
    .filter(m => m.item.status === 'completed')
    .sort((a, b) => b.item.startedAtMs - a.item.startedAtMs)
  const stopped = items
    .filter(m => m.item.status === 'failed' || m.item.status === 'killed')
    .sort((a, b) => b.item.startedAtMs - a.item.startedAtMs)

  const header = (
    <Box key="header" flexDirection="row" justifyContent="space-between" width={width} marginBottom={1}>
      <Text bold color={running.length ? ACCENT : GOOD}>Claude subagents</Text>
      <Text dimColor>{`${props.list.length} in this chat`}</Text>
    </Box>
  )

  const tiles: { label: string; value: string }[] = []
  const totalTokens = props.list.reduce((sum, item) => sum + tokensOf(item), 0)
  if (totalTokens > 0) {
    tiles.push({ label: 'Subagent tokens', value: tokenText(totalTokens) })
  }
  const start = Math.min(...props.list.map(i => i.startedAtMs))
  const end = running.length > 0 ? props.nowMs : Math.max(...props.list.map(i => i.endedAtMs || i.startedAtMs))
  tiles.push({ label: 'Time', value: clockTime(Math.max(0, end - start)) })

  const tileW = Math.floor((width - (tiles.length - 1)) / tiles.length)
  const tilesRow = (
    <Box key="tiles" flexDirection="row" gap={1} width={width} marginBottom={1}>
      {tiles.map(t => (
        <Box key={`tile-${t.label}`} flexDirection="column" borderStyle="round" paddingX={1} paddingY={1} width={tileW}>
          <Text dimColor wrap="truncate-end">{t.label}</Text>
          <Text bold color={ACCENT} wrap="truncate-end">{t.value}</Text>
        </Box>
      ))}
    </Box>
  )

  const card = ({ item, seat, hue }: Member) => {
    const live = item.status === 'running'
    const phase = phaseOf(item)
    const steps = item.steps ?? 0
    const mark = live ? '●' : phase === 'done' ? '✓' : '✗'
    const markColor = phase === 'failed' ? BAD : GOOD
    const time = clockTime((live ? props.nowMs : (item.endedAtMs || props.nowMs)) - item.startedAtMs)
    const meta = [tokensOf(item) > 0 ? `${tokenText(tokensOf(item))} tokens` : '', time].filter(Boolean).join(' · ')
    const who = [item.type, shortModel(item.model), item.effort ?? '', item.background ? 'bg' : ''].filter(Boolean).join(' · ')
    const spin = SPIN[props.tick % SPIN.length]
    const pulse = PULSE[props.tick % PULSE.length]
    const lead = live
      ? `Step ${steps} · ${item.now || 'Getting started'}`
      : phase === 'done'
      ? `Done · ${steps} step${steps === 1 ? '' : 's'}`
      : `Stopped before it finished · ${steps} step${steps === 1 ? '' : 's'}`
    const leadW = Math.max(6, cw - (live ? 2 + pulse.length + 1 : 0))
    const history = (live ? (item.recent ?? []).slice(0, -1) : item.recent ?? []).slice(-HISTORY)
    const [b1, b2, b3] = cardBarText(phase, cw, props.tick, seat)
    const barColor = phase === 'failed' ? BAD : hueOf(hue).color
    const barPx = Math.max(60, Math.floor(cw * 7))
    const frame = live ? props.tick % FRAMES : 0

    const pet = Svg ? (
      <Box key={`pet-${item.key}`} width={PET_W} flexShrink={0}>
        <Svg source={petSvg(hue, frame)} alt={`Claude crab, ${hueOf(hue).name}`} width={PET_PX_W} height={PET_PX_H} />
      </Box>
    ) : (
      <Box key={`pet-${item.key}`} width={PET_W} flexShrink={0} flexDirection="column">
        <Text color={hueOf(hue).color}>{frame % 2 ? ' ▜█▛' : ' ▟█▙'}</Text>
        <Text color={hueOf(hue).color}>{frame % 2 ? ' ▘ ▝' : '  ▘▝'}</Text>
      </Box>
    )

    return (
      <Box
        key={`card-${item.key}`}
        flexDirection="row"
        width={width}
        marginBottom={1}
        borderStyle="round"
        borderColor={live ? hueOf(hue).color : undefined}
        borderDimColor={!live}
        paddingX={1}
        paddingY={1}
        gap={0}
      >
        {pet}
        <Box flexDirection="column" width={cw}>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Box width={cw - 2}>
              <Text bold wrap="truncate-end">{cut(item.description, cw - 2)}</Text>
            </Box>
            <Text bold color={markColor}>{mark}</Text>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Text dimColor wrap="truncate-end">{cut(who, Math.max(4, cw - meta.length - 1))}</Text>
            <Text dimColor>{meta}</Text>
          </Box>
          <Box flexDirection="row" width={cw} marginTop={1}>
            {live ? <Text bold color={ACCENT}>{`${spin} `}</Text> : null}
            <Box width={leadW}>
              <Text bold={live} color={live ? ACCENT : phase === 'done' ? GOOD : BAD} wrap="truncate-end">{cut(lead, leadW)}</Text>
            </Box>
            {live ? <Text color={ACCENT}>{` ${pulse}`}</Text> : null}
          </Box>
          {history.map((line, i) => (
            <Text key={`h-${item.key}-${i}`} dimColor wrap="truncate-end">{cut(`  ${line}`, cw)}</Text>
          ))}
          {Svg ? (
            <Box key={`bar-${item.key}`} width={cw} marginTop={1}>
              <Svg source={cardBarSvg(phase, hueOf(hue).color, barPx, seat)} alt={live ? 'Working' : phase === 'done' ? 'Done' : 'Stopped'} width={barPx} height={CARD_BAR_H} />
            </Box>
          ) : (
            <Text key={`bar-${item.key}`} wrap="truncate-end">
              <Text dimColor>{b1}</Text>
              <Text color={barColor}>{b2}</Text>
              <Text dimColor>{b3}</Text>
            </Text>
          )}
        </Box>
      </Box>
    )
  }

  const group = (id: string, title: string, members: Member[], fill: string, ink: string) => {
    if (members.length === 0) return null
    return (
      <Box key={`grp-${id}`} flexDirection="column" width={width} marginTop={1}>
        <Box key={`head-${id}`} flexDirection="row" width={width} backgroundColor={fill} paddingX={1} marginBottom={1}>
          <Text bold color={ink} backgroundColor={fill} wrap="truncate-end">
            {`▾ ${title} · ${members.length}`.padEnd(Math.max(title.length + 6, width - 2))}
          </Text>
        </Box>
        {members.map(card)}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" width={width}>
      {header}
      {tiles.length ? tilesRow : null}
      {group('running', 'Running', running, GOOD, '#ffffff')}
      {group('finished', 'Finished', finished, WARN, INK)}
      {group('stopped', 'Stopped', stopped, BAD, '#ffffff')}
    </Box>
  )
}

// ---------- The agy arch: a pixel arch in the task's colour that floats on odd frames ----------

/** A colour between `a` and `b`, both #rrggbb; `t` from 0 to 1. */
export function mix(a: string, b: string, t: number): string {
  const at = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16)
  return `#${[0, 1, 2].map(i => Math.round(at(a, i) + (at(b, i) - at(a, i)) * t).toString(16).padStart(2, '0')).join('')}`
}

// Rows of the arch on a 16 by 12 grid: [y, from, to] spans, two per row once it opens.
const ARCH_ROWS: [number, number, number][] = [
  [1, 6, 9],
  [2, 5, 10],
  [3, 4, 11],
  [4, 4, 6], [4, 9, 11],
  [5, 3, 6], [5, 9, 12],
  [6, 3, 5], [6, 10, 12],
  [7, 2, 5], [7, 10, 13],
  [8, 2, 4], [8, 11, 13],
  [9, 1, 4], [9, 11, 14],
  [10, 1, 3], [10, 12, 14],
]

/** One frame of the arch. Even frames rest a pixel low; odd frames float a pixel up. */
export function arch(frame: number): Px[] {
  const dy = frame % 2 === 1 ? 0 : 1
  const out: Px[] = []
  for (const [y, from, to] of ARCH_ROWS) {
    for (let x = from; x <= to; x += 1) out.push([x, y + dy])
  }
  return out
}

const archCache = new Map<string, string>()

/** The arch in hue `hue`, lighter towards the top like the Antigravity mark, outlined so it reads on light and dark. */
export function archSvg(hue: number, frame: number): string {
  const key = `${hue % HUES.length}:${frame % 2}`
  const hit = archCache.get(key)
  if (hit) return hit
  const body = arch(frame)
  const base = hueOf(hue).color
  const top = Math.min(...body.map(([, y]) => y))
  const shade = (y: number) => (y - top <= 2 ? mix(base, '#ffffff', 0.45) : y - top <= 4 ? mix(base, '#ffffff', 0.2) : base)
  const has = new Set(body.map(([x, y]) => `${x},${y}`))
  const ring = new Set<string>()
  for (const [x, y] of body) {
    for (const [ax, ay] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as Px[]) {
      const k = `${ax},${ay}`
      if (!has.has(k)) ring.add(k)
    }
  }
  const rect = (x: number, y: number, c: string) => `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="${c}"/>`
  const parts = [
    ...[...ring].map(k => {
      const [x, y] = k.split(',').map(Number)
      return rect(x!, y!, OUTLINE)
    }),
    ...body.map(([x, y]) => rect(x, y, shade(y))),
  ]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 14" width="${PET_PX_W}" height="${PET_PX_H}" shape-rendering="crispEdges">${parts.join('')}</svg>`
  archCache.set(key, svg)
  return svg
}

/** The terminal's arch: two lines of block glyphs, floating on odd frames. */
export function archGlyph(frame: number): [string, string] {
  return frame % 2 === 1 ? [' ▗▛▜▖', ' ▘  ▝'] : ['  ▄▄ ', ' ▟▘▝▙']
}

// ---------- agy cards: a swarm task or a direct agy call, drawn like a subagent card with an arch ----------

export type AgyItem = { key: string; title: string; who: string; phase: Phase; lead: string; meta: string; hue: number; seat: number }

// agy cards start four colours along, so the first agy arch and the first crab differ.
const AGY_HUE_OFFSET = 4

/** "gemini-3.8-flash-low" reads "Flash low"; "gemini-4-argon-high" reads "Argon high"; Claude ids go through shortModel. */
export function agyModel(model: string): string {
  const g = /gemini-[\d.]+-(flash|pro|argon|hydrogen|neon)(?:-(\w+))?/i.exec(model)
  if (g) {
    const fam = g[1]![0]!.toUpperCase() + g[1]!.slice(1).toLowerCase()
    return g[2] ? `${fam} ${g[2]}` : fam
  }
  return shortModel(model)
}

const phaseOfStatus = (status: string): Phase =>
  status === 'running' ? 'working' : status === 'lost' || status === 'failed' || status.includes('fail') ? 'failed' : 'done'

export function agyItemFromTask(task: TaskView, seat: number): AgyItem {
  const phase = phaseOfStatus(task.status)
  const tries = task.attempts > 1 ? ` on attempt ${task.attempts}` : ''
  const lead =
    phase === 'working'
      ? `Attempt ${Math.max(1, task.attempts)} · running`
      : phase === 'done'
        ? `Passed${tries}`
        : task.status === 'lost'
          ? 'Stopped · the runner exited before it finished'
          : `Failed${tries}${task.failNote ? ` · ${task.failNote}` : ''}`
  const time = clockTime(task.elapsedS * 1000) + (phase === 'working' && task.timeoutS > 0 ? ` / ${clockTime(task.timeoutS * 1000)}` : '')
  return {
    key: `task-${task.key}`,
    title: task.key,
    who: [agyModel(task.model), task.engine].filter(Boolean).join(' · '),
    phase,
    lead,
    meta: [task.tokens > 0 ? `${tokenText(task.tokens)} tokens` : '', time].filter(Boolean).join(' · '),
    hue: seat + AGY_HUE_OFFSET,
    seat,
  }
}

export function agyItemFromCall(call: DirectCall, seat: number): AgyItem {
  const phase: Phase = call.state === 'live' ? 'working' : call.state === 'done' ? 'done' : 'failed'
  const lead = call.state === 'live' ? 'Running' : call.state === 'done' ? 'Done' : call.state === 'fail' ? 'Failed' : 'Lost track of it'
  const folder = call.cwd ? (call.cwd.split(/[/\\]/).filter(Boolean).pop() ?? call.cwd) : ''
  const tokens = call.inputTokens + call.outputTokens
  return {
    key: `call-${call.id}`,
    title: call.head || '(no command)',
    who: [agyModel(call.model), folder].filter(Boolean).join(' · '),
    phase,
    lead,
    meta: [tokens > 0 ? `${tokenText(tokens)} tokens` : '', clockTime(call.elapsedS * 1000)].filter(Boolean).join(' · '),
    hue: seat + AGY_HUE_OFFSET,
    seat,
  }
}

/** One agy card: arch, title and mark, model and meta, the lead line, and the sparkle bar. */
export function AgyCard(props: { item: AgyItem; width: number; tick: number; Box: any; Text: any; Svg: any | null }) {
  const { item, Box, Text, Svg } = props
  const width = Math.max(32, props.width)
  const cw = width - 4 - PET_W
  const live = item.phase === 'working'
  const color = hueOf(item.hue).color
  const frame = live ? props.tick % 4 : 0
  const mark = live ? '●' : item.phase === 'done' ? '✓' : '✗'
  const markColor = item.phase === 'failed' ? BAD : GOOD
  const spin = SPIN[props.tick % SPIN.length]!
  const pulse = PULSE[props.tick % PULSE.length]!
  const leadW = Math.max(6, cw - (live ? 2 + pulse.length + 1 : 0))
  const [b1, b2, b3] = cardBarText(item.phase, cw, props.tick, item.seat)
  const barPx = Math.max(60, Math.floor(cw * 7))
  const [g1, g2] = archGlyph(frame)
  return (
    <Box key={`agy-${item.key}`} flexDirection="row" width={width} marginBottom={1} borderStyle="round"
         borderColor={live ? color : undefined} borderDimColor={!live} paddingX={1} paddingY={1} gap={0}>
      {Svg ? (
        <Box width={PET_W} flexShrink={0}>
          <Svg source={archSvg(item.hue, frame)} alt={`agy arch, ${hueOf(item.hue).name}`} width={PET_PX_W} height={PET_PX_H} />
        </Box>
      ) : (
        <Box width={PET_W} flexShrink={0} flexDirection="column">
          <Text color={color}>{g1}</Text>
          <Text color={color}>{g2}</Text>
        </Box>
      )}
      <Box flexDirection="column" width={cw}>
        <Box flexDirection="row" justifyContent="space-between" width={cw}>
          <Box width={cw - 2}>
            <Text bold wrap="truncate-end">{cut(item.title, cw - 2)}</Text>
          </Box>
          <Text bold color={markColor}>{mark}</Text>
        </Box>
        <Box flexDirection="row" justifyContent="space-between" width={cw}>
          <Text dimColor wrap="truncate-end">{cut(item.who, Math.max(4, cw - item.meta.length - 1))}</Text>
          <Text dimColor>{item.meta}</Text>
        </Box>
        <Box flexDirection="row" width={cw} marginTop={1}>
          {live ? <Text bold color={ACCENT}>{`${spin} `}</Text> : null}
          <Box width={leadW}>
            <Text bold={live} color={live ? ACCENT : item.phase === 'done' ? GOOD : BAD} wrap="truncate-end">{cut(item.lead, leadW)}</Text>
          </Box>
          {live ? <Text color={ACCENT}>{` ${pulse}`}</Text> : null}
        </Box>
        {Svg ? (
          <Box width={cw} marginTop={1}>
            <Svg source={cardBarSvg(item.phase, color, barPx, item.seat + 50)} alt={live ? 'Working' : item.phase === 'done' ? 'Done' : 'Stopped'} width={barPx} height={CARD_BAR_H} />
          </Box>
        ) : (
          <Text wrap="truncate-end">
            <Text dimColor>{b1}</Text>
            <Text color={item.phase === 'failed' ? BAD : color}>{b2}</Text>
            <Text dimColor>{b3}</Text>
          </Text>
        )}
      </Box>
    </Box>
  )
}

