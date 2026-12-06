import type { EngineInterface, Register } from 'claude-code'
import { capLog, decide, decisionLine, isHardKeyword, isMechanicalShape } from './classify'
import type { Tier } from './classify'
import { addUsage, costUsd, emptyUsage, formatReceipt } from './receipt'
import type { Usage } from './receipt'

// The /mods switchboard: "model-router": false in ~/.claude/mods/switches.json turns this mod off in every chat.
let switchedOff = false
let switchWatch: { cancel: () => void } | null = null

async function homeDir($: EngineInterface): Promise<string> {
  return ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/\\/g, '/')
}

// One file per session so two chats never race on the same overwrite; rows without `kind` are turn decisions.
let logPath = ''
let sessionCwd = ''

async function appendLog($: EngineInterface, rec: object): Promise<void> {
  if (logPath === '') return
  try {
    const prev = (await $.fs.exists(logPath)) ? String(await $.fs.read(logPath)) : ''
    await $.fs.write(logPath, capLog(prev + decisionLine(rec)))
  } catch {
    // logging must never break a turn
  }
}

type AgentRun = { model: string; effort: string; usage: Usage }
const agentRuns = new Map<string, AgentRun>() // agentId -> what it has spent so far
const agentByToolUse = new Map<string, string>() // Agent tool_use_id -> agentId
let rootModel = ''
let rootEffort = ''

async function readSwitch($: EngineInterface): Promise<void> {
  try {
    const home = await homeDir($)
    const path = `${home}/.claude/mods/switches.json`
    if (!home || !(await $.fs.exists(path))) {
      switchedOff = false
      return
    }
    const json = JSON.parse(String(await $.fs.read(path))) as Record<string, unknown> | null
    switchedOff = !!json && typeof json === 'object' && json['model-router'] === false
  } catch {
    switchedOff = false
  }
}

function watchSwitch($: EngineInterface): void {
  switchWatch ??= $.clock.every(3000, () => {
    void readSwitch($)
  })
}

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type Plan = { tier: Tier; model?: string; effort?: Effort }

const LEVELS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const TIERS: Tier[] = ['mechanical', 'ordinary', 'hard']
const CLASSIFY_TIMEOUT_MS = 6000

const RUBRIC = [
  'Classify the engineering task below.',
  'mechanical = small, local, low-risk edit or lookup with an obvious answer (rename, format, typo, run a command, read a file).',
  'ordinary = normal engineering: implement a feature, fix a bug, write tests, explain code.',
  'hard = high-stakes or deeply difficult: security, data migration, production, concurrency, architecture, ambiguous root-cause debugging.',
  'When unsure, pick the harder label.',
  '',
  'Task:',
].join('\n')

const rank = (e: unknown) => (typeof e === 'string' ? LEVELS.indexOf(e as Effort) : -1)

export const register: Register = (on, options) => {
  const plans = new Map<string, Plan>()
  const isModelSwitching = options.switchModel === true
  const mechanicalModel = String(options.mechanicalModel ?? 'haiku')
  const hardModel = String(options.hardModel ?? 'opus')
  const mechanicalEffort = (options.mechanicalEffort ?? 'low') as Effort
  const hardEffort = (options.hardEffort ?? 'high') as Effort
  const logDecisions = options.logDecisions !== false
  const agentReceipts = options.agentReceipts !== false

  on('session.start', async ($, e, next) => {
    await readSwitch($)
    watchSwitch($)
    sessionCwd = e.cwd
    agentRuns.clear()
    agentByToolUse.clear()
    const home = await homeDir($)
    logPath =
      home && logDecisions
        ? `${home}/.claude/mods/model-router/${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}.jsonl`
        : ''
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (switchedOff) return next(e)
    try {
      const text = e.text.trim()

      if (text === '' || text.startsWith('/')) {
        return next(e)
      }

      let label: string | undefined
      let classifyMs: number | null = null
      if (!isHardKeyword(text)) {
        const failed = Symbol('timeout')
        const startedAt = await $.clock.now()
        const result = await Promise.race([
          $.model.classify(`${RUBRIC}\n${text.slice(0, 2000)}`, TIERS, { model: 'haiku' }),
          $.clock.sleep(CLASSIFY_TIMEOUT_MS).then(() => failed),
        ])

        if (result === failed) {
          throw new Error('classifier timed out')
        }

        classifyMs = (await $.clock.now()) - startedAt
        label = result
      }

      const { tier, why } = decide(text, label)

      const plan: Plan = { tier }

      if (tier === 'mechanical') {
        plan.effort = mechanicalEffort
        plan.model = isModelSwitching ? mechanicalModel : undefined
      } else if (tier === 'hard') {
        plan.effort = hardEffort
        plan.model = isModelSwitching ? hardModel : undefined
      }

      plans.set(e.turnId, plan)

      await appendLog($, {
        t: new Date().toISOString(),
        turn: e.turnId,
        cwd: sessionCwd,
        tier,
        why,
        label: label ?? null,
        classifyMs,
        keyword: isHardKeyword(text),
        shape: isMechanicalShape(text),
        len: text.length,
        model: plan.model ?? null,
        effort: plan.effort ?? null,
        switching: isModelSwitching,
      })

      const acts = [
        plan.model ? `model ${plan.model}` : null,
        plan.effort ? `effort ${plan.effort}` : null,
      ].filter(Boolean)

      $.ui.log(
        `model-router: ${tier} (${why}) -> ${acts.length > 0 ? acts.join(', ') : 'session defaults unchanged'}` +
          (!isModelSwitching && tier !== 'ordinary' ? ' [model switching off]' : ''),
      )
    } catch (err) {
      plans.delete(e.turnId)
      await appendLog($, {
        t: new Date().toISOString(),
        turn: e.turnId,
        cwd: sessionCwd,
        tier: null,
        why: `failed: ${err instanceof Error ? err.message : 'unknown'}`,
        label: null,
        classifyMs: null,
        keyword: isHardKeyword(e.text),
        shape: isMechanicalShape(e.text),
        len: e.text.length,
        model: null,
        effort: null,
        switching: isModelSwitching,
      })
      $.ui.log(`model-router: failed (${err instanceof Error ? err.message : 'unknown'}); request unchanged`)
    }

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (switchedOff) return yield* next(e)
    const plan = e.agentId === undefined ? plans.get(e.turnId) : undefined
    let sent = e

    if (plan !== undefined) {
      const model = plan.model ?? e.model
      const isHaiku = /haiku/i.test(model)
      let effort = e.effort

      if (plan.effort !== undefined && e.effort !== undefined && !isHaiku) {
        if (plan.tier === 'mechanical') {
          effort = plan.effort
        } else if (typeof e.effort === 'string' && rank(plan.effort) > rank(e.effort)) {
          effort = plan.effort
        }
      }

      sent = { ...e, model, effort }
    }

    const r = yield* next(sent)

    // Feeds the agent receipt: what each subagent ran on and spent, and what the main thread runs on.
    try {
      const effortText = sent.effort === undefined ? '' : String(sent.effort)
      if (e.agentId !== undefined) {
        const run = agentRuns.get(e.agentId) ?? { model: '', effort: '', usage: emptyUsage() }
        agentRuns.set(e.agentId, {
          model: r.usage?.model ?? sent.model,
          effort: effortText || run.effort,
          usage: addUsage(run.usage, r.usage),
        })
      } else {
        rootModel = sent.model
        rootEffort = effortText
      }
    } catch {
      // the receipt is a courtesy; never break a step
    }

    return r
  })

  // Ties each subagent to the Agent call that started it, so that call's result can carry its receipt.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    try {
      if (!switchedOff && r.agentId) agentByToolUse.set(e.tool_use_id, r.agentId)
    } catch {
      // ignore
    }
    return r
  }).catch(($, e, next) => next(e))

  // Background Agent calls return before the subagent finishes, so only foreground calls get a receipt.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const outcome = await next(e)
    if (switchedOff || !agentReceipts || outcome.deny !== undefined) return outcome
    if ((e as { run_in_background?: boolean }).run_in_background === true) return outcome
    try {
      const id = agentByToolUse.get(e.tool_use_id)
      agentByToolUse.delete(e.tool_use_id)
      const run = id === undefined ? undefined : agentRuns.get(id)
      if (id === undefined || run === undefined || run.model === '') return outcome
      agentRuns.delete(id)
      const label = String((e as { description?: string }).description ?? 'agent')
      const text = formatReceipt({
        label,
        model: run.model,
        effort: run.effort,
        usage: run.usage,
        rootModel,
        rootEffort,
      })
      $.ui.log(text)
      await appendLog($, {
        kind: 'agent',
        t: new Date().toISOString(),
        cwd: sessionCwd,
        label,
        model: run.model,
        effort: run.effort || null,
        usage: run.usage,
        cost: costUsd(run.usage, run.model),
        rootModel: rootModel || null,
        rootEffort: rootEffort || null,
        rootCost: rootModel ? costUsd(run.usage, rootModel) : null,
      })
      // ref makes core reuse its own messages verbatim, which would drop our context line.
      const { ref: _ref, ...rest } = outcome
      return { ...rest, context: [...(outcome.context ?? []), text] }
    } catch {
      return outcome
    }
  }).catch(($, e, next) => next(e))

  on('turn.complete', ($, e, next) => {
    if (switchedOff) return next(e)
    plans.clear()

    return next(e)
  })
}
