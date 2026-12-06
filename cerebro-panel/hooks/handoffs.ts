// cache-keeper's saved handoffs: YYYY-MM-DD-HHMM-<project>-<session8>.md
const NAME = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})-(.+)-([0-9a-f]{8})\.md$/

export type HandoffFile = { name: string; when: string; project: string }

export function parseHandoffName(name: string): HandoffFile | null {
  const m = NAME.exec(name)
  if (!m) return null
  return { name, when: `${m[2]}-${m[3]} ${m[4]}:${m[5]}`, project: m[6] }
}

// Newest first: the names start with the timestamp, so they sort by time
export function newestHandoffs(names: readonly string[], limit: number): HandoffFile[] {
  return names
    .map(parseHandoffName)
    .filter((h): h is HandoffFile => h !== null)
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    .slice(0, Math.max(0, limit))
}

export function handoffTitle(text: string): string {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
  const head = lines.find(l => /^#\s*Session Handoff:/i.test(l))
  const title = head ? head.replace(/^#\s*Session Handoff:\s*/i, '') : (lines[0] ?? '').replace(/^#+\s*/, '')
  if (title === '') return '(untitled)'
  return title.length > 60 ? title.slice(0, 59) + '…' : title
}

// Same wording as cache-keeper's own continuation prompt
export function resumePrompt(path: string, text: string): string {
  return `Handoff from my previous session (saved at ${path}):\n\n${text.trim()}`
}

// "/cerebro" args: null = not a resume, 0 = resume and ask which, n >= 1 = resume the nth newest, -1 = bad args
export function parseResumeArgs(args: string): number | null {
  const [verb, n, ...rest] = args.trim().toLowerCase().split(/\s+/)
  if (verb !== 'resume') return null
  if (n === undefined) return 0
  if (rest.length > 0 || !/^[1-9]\d*$/.test(n)) return -1
  return Number(n)
}
