export type Tier = 'mechanical' | 'ordinary' | 'hard'

export const MECHANICAL_MAX_CHARS = 300

const HARD =
  /\b(prod(uction)?|migrat\w+|security|vulnerab\w+|auth(n|z|entication|orization)?|payments?|billing|credentials?|secrets?|encrypt\w*|race conditions?|deadlocks?|data loss|irreversible|roll ?back|architecture|redesign|root cause|concurren\w+|schema change|drop table|force[- ]push|incident|outage|compliance)\b/i

const MECHANICAL =
  /\b(rename|typos?|re-?format|prettier|lint|add (a )?comments?|bump|sort imports|git (status|log|diff)|list (the )?files|run (the )?tests?|fix (the )?(whitespace|indentation))\b/i

export const isHardKeyword = (text: string) => HARD.test(text)

export const isMechanicalShape = (text: string) =>
  MECHANICAL.test(text) && text.length <= MECHANICAL_MAX_CHARS && text.split('\n').length <= 3

export type Decision = { tier: Tier; why: string }

// Keyword first, then the classifier label gated by the shape heuristic; a label alone never moves a turn down.
export function decide(text: string, label: string | undefined): Decision {
  if (isHardKeyword(text)) return { tier: 'hard', why: 'high-stakes keyword' }
  if (label === 'hard') return { tier: 'hard', why: 'classifier says hard' }
  if (label === 'mechanical' && isMechanicalShape(text)) {
    return { tier: 'mechanical', why: 'classifier and heuristics agree' }
  }
  if (label === 'mechanical') {
    return { tier: 'ordinary', why: 'classifier said mechanical but heuristics did not confirm; not moving down' }
  }
  if (label === 'ordinary') return { tier: 'ordinary', why: 'classifier says ordinary' }
  return { tier: 'ordinary', why: 'classifier gave no clear label; staying at the baseline' }
}

// One row per turn. No prompt text: this file may hold a coworker's work.
export type DecisionRecord = {
  t: string
  turn: string
  cwd: string
  tier: Tier | null
  why: string
  label: string | null
  classifyMs: number | null
  keyword: boolean
  shape: boolean
  len: number
  model: string | null
  effort: string | null
  switching: boolean
}

export const decisionLine = (rec: object) => `${JSON.stringify(rec)}\n`

const LOG_MAX_CHARS = 200_000

// Drops whole oldest lines so the file stays valid JSONL.
export function capLog(text: string): string {
  if (text.length <= LOG_MAX_CHARS) return text
  const cut = text.indexOf('\n', text.length - LOG_MAX_CHARS)
  return cut === -1 ? '' : text.slice(cut + 1)
}
