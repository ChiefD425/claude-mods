export type Usage = { input: number; output: number; thinking: number; cacheRead: number }

export type TaskView = {
  key: string
  taskdir: string
  engine: string
  model: string
  status: string
  attempts: number
  elapsedS: number
  timeoutS: number
  verdict: string
  failNote: string
  tokens: number
  usage: Usage
}

export type RunView = {
  runId: string
  runName: string
  state: string
  startedAt: string
  elapsedS: number
  pass: number
  fail: number
  isFinished: boolean
  isStale: boolean
  tasks: TaskView[]
  tokens: number
  usage: Usage
}

export type DirectCall = {
  id: string
  state: 'live' | 'done' | 'fail' | 'lost'
  head: string
  model: string
  cwd: string
  elapsedS: number
  inputTokens: number
  outputTokens: number
}

export type SubagentView = {
  key: string
  agentId: string
  description: string
  type: string
  model: string
  background: boolean
  status: 'running' | 'completed' | 'failed' | 'killed'
  startedAtMs: number
  endedAtMs: number
  tokens: number
  input: number
  output: number
  cacheRead: number
  toolUses: number
  /** Reasoning effort of the subagent's latest model request, as text: 'low', 'high', '8000'. */
  effort?: string
  /** Tool calls the subagent has made so far, counted live. */
  steps?: number
  /** Plain words for the subagent's latest tool call, e.g. 'Reading register.tsx'. '' once finished. */
  now?: string
  /** Total of the subagent's latest model request (context plus reply): the Agent tool's own measure. */
  liveTokens?: number
  /** Colour index 0-7 for the subagent's card and crab, picked when its row is made. */
  hue?: number
  /** Plain words for the subagent's last 4 tool calls, oldest first; the last one is `now`. */
  recent?: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'cerebro-panel': {
      autoOpenedFor: string
      poll: {
        at: number
        files: number
        error: string
        runsDir?: string
      }
      subagentsVersion: number
      quotaVersion: number
      planVersion: number
    }
  }
}


