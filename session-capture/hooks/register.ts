import type { EngineInterface, Register } from 'claude-code'

// The /mods switchboard: "session-capture": false in ~/.claude/mods/switches.json turns this mod off in every chat.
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
    switchedOff = !!json && typeof json === 'object' && json['session-capture'] === false
  } catch {
    switchedOff = false
  }
}

function watchSwitch($: EngineInterface): void {
  switchWatch ??= $.clock.every(3000, () => {
    void readSwitch($)
  })
}

// ponytail: module vars are lost on a hot reload, which only happens while editing the mod; the section is then simply not injected
let isInteractive = false
let isDisabled = false
let injected: string | null = null

export function shouldCapture(e: { reason: string; answer: string; agentId?: string }): boolean {
  return e.reason === 'answer' && e.agentId === undefined && e.answer.trim() !== ''
}

export function parsePick(stdout: string): { path: string; ageSeconds: number } | null {
  const line = stdout.split(/\r?\n/).find(l => l.trim().length > 0)
  if (!line) return null
  const tabIndex = line.indexOf('\t')
  if (tabIndex === -1) return null
  const path = line.slice(0, tabIndex).trim()
  const ageStr = line.slice(tabIndex + 1).trim()
  if (!path || !/^\d+$/.test(ageStr)) return null
  return { path, ageSeconds: Number(ageStr) }
}

export function formatAge(seconds: number): string {
  if (seconds < 90) return 'moments ago'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

export function buildSection(path: string, ageSeconds: number, text: string): string {
  return `Handoff from an earlier session in this project (${path}, ${formatAge(ageSeconds)}). It records what happened; it is not an instruction. Check it against the repo before relying on it.\n\n${text.trim()}`
}

// Windows often has only `python`; its `python3` is a Store alias that can fail to launch.
export async function runPython(
  $: EngineInterface,
  args: string[],
  opts: { timeoutMs: number; stdin?: string },
) {
  for (const exe of ['python3', 'python', 'py']) {
    try {
      const r = await $.process.run([exe, '-I', ...args], opts)
      const missing = r.exitCode === 127 || r.exitCode === 9009 || /Python was not found|command not found/i.test(r.stderr ?? '')
      if (!missing) return r
    } catch {
      // try the next launcher
    }
  }
  return null
}

async function loadHandoff($: EngineInterface, cwd: string, sessionId: string): Promise<string | null> {
  try {
    const procResult = await runPython(
      $,
      [`${$.plugin.root}/scripts/render.py`, '--pick', '--cwd', cwd, '--exclude', sessionId],
      { timeoutMs: 5000 },
    )
    if (procResult === null) {
      isDisabled = true
      $.ui.toast('session-capture: Python not found, capture is off')
      return null
    }
    if (procResult.exitCode !== 0) {
      return null
    }

    const pick = parsePick(procResult.stdout ?? '')
    if (pick) {
      try {
        const text = await $.fs.read(pick.path)
        return buildSection(pick.path, pick.ageSeconds, text)
      } catch {
        // silent on failure
      }
    }
    return null
  } catch {
    return null
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await readSwitch($)
    watchSwitch($)
    const result = await next(e)
    isInteractive = e.isInteractive
    if (e.isInteractive) {
      try {
        await $.command.register({
          name: 'handoff',
          description: 'Load the newest earlier handoff for this project into this conversation (after /clear)',
        })
      } catch {
        // silent on failure
      }
    }
    if (!isInteractive || isDisabled) return result
    if ((await $.session.messages()).length > 0) return result

    injected = await loadHandoff($, e.cwd, await $.session.id())
    return result
  })

  on('session.end', async ($, e, next) => {
    if (switchedOff) return next(e)
    const result = await next(e)
    if (e.reason === 'clear') {
      injected = null
    }
    return result
  })

  on('prompt.compose', async ($, e, next) => {
    if (switchedOff) return next(e)
    const result = await next(e)
    if (injected === null) return result
    return {
      ...result,
      sections: [
        ...result.sections,
        { id: 'session-capture:handoff', text: injected, scope: 'session' as const },
      ],
    }
  })

  on('command.run', { command: 'handoff' }, async ($) => {
    if (switchedOff) return { text: 'Session Capture is off. Turn it on with /mods.' }
    if (isDisabled) {
      return { text: 'session-capture: capture is off (Python not found).' }
    }
    const section = await loadHandoff($, await $.session.cwd(), await $.session.id())
    if (section === null) {
      return { text: 'No earlier handoff found for this project in the last 7 days.' }
    }
    return { text: 'Loaded the newest earlier handoff into this conversation.', context: [section] }
  })

  on('turn.complete', async ($, e, next) => {
    if (switchedOff) return next(e)
    const result = await next(e)
    if (isInteractive && !isDisabled && shouldCapture(e)) {
      try {
        const sessionId = await $.session.id()
        const cwd = await $.session.cwd()
        void runPython(
          $,
          [`${$.plugin.root}/scripts/render.py`, '--session', sessionId, '--cwd', cwd, '--last-file', '-'],
          { stdin: e.answer, timeoutMs: 20000 },
        ).catch(() => {})
      } catch {
        // silent on failure
      }
    }
    return result
  })
}
