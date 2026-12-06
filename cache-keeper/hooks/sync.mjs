// Sync is opt-in; it runs only when the handoffs folder is itself a git repository with a remote,
// so the address stays in the user's local .git/config and never in this plugin.

// Ported from session-capture/scripts/scrub.py.
// shortcut: pattern-based, misses unlabelled secrets; keep the remote private
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/,
  /sk-[A-Za-z0-9_-]{20,}/,
  /sk_live_[A-Za-z0-9]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /glpat-[A-Za-z0-9_-]{15,}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /\bbearer\s+[A-Za-z0-9._~+\/=-]{16,}/i,
  /:\/\/[^\/\s:@]+:[^\/\s@]+@/,
  /\b[A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key)[A-Za-z0-9_]*\s*[=:]\s*["']?[^\s"']+/i,
];

const HANDOFF_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}-[^\/]+-[0-9a-f]{8}\.md$/;

export function looksSecret(text) {
  if (!text) return false;
  return SECRET_PATTERNS.some((re) => re.test(text));
}

function formatError(args, res) {
  const firstLine = (res.stderr || '').trim().split(/\r?\n/)[0].trim();
  if (firstLine) return firstLine.slice(0, 120);
  return `git ${args[0]} failed`;
}

export async function syncHandoffs(run, read) {
  const prefixRes = await run(['rev-parse', '--show-prefix']);
  if (prefixRes.exitCode !== 0 || prefixRes.stdout.trim() !== '') {
    return { enabled: false, held: [], error: '' };
  }

  const remoteRes = await run(['remote']);
  if (remoteRes.exitCode !== 0) {
    return { enabled: false, held: [], error: '' };
  }
  const remotes = (remoteRes.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (remotes.length === 0) {
    return { enabled: false, held: [], error: '' };
  }
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];

  const held = [];
  const send = [];
  const statusArgs = ['status', '--porcelain', '-z', '--untracked-files=all'];
  const statusRes = await run(statusArgs);
  if (statusRes.exitCode !== 0) {
    return { enabled: true, held, error: formatError(statusArgs, statusRes) };
  }

  for (const record of (statusRes.stdout || '').split('\0')) {
    const match = record.match(/^(..) (.*)$/s);
    if (!match) continue;
    const [, status, name] = match;
    if (status.includes('D') || !HANDOFF_NAME.test(name)) continue;
    if (looksSecret(await read(name))) {
      held.push(name);
    } else {
      send.push(name);
    }
  }

  if (send.length > 0) {
    const addArgs = ['add', '--', ...send];
    const addRes = await run(addArgs);
    if (addRes.exitCode !== 0) {
      return { enabled: true, held, error: formatError(addArgs, addRes) };
    }
    const commitArgs = ['commit', '-q', '-m', 'handoff', '--', ...send];
    const commitRes = await run(commitArgs);
    if (commitRes.exitCode !== 0) {
      return { enabled: true, held, error: formatError(commitArgs, commitRes) };
    }
  }

  const branchArgs = ['symbolic-ref', '--short', 'HEAD'];
  const branchRes = await run(branchArgs);
  if (branchRes.exitCode !== 0) {
    return { enabled: true, held, error: formatError(branchArgs, branchRes) };
  }
  const branch = branchRes.stdout.trim();

  const lsArgs = ['ls-remote', '--heads', remote, branch];
  const lsRes = await run(lsArgs);
  if (lsRes.exitCode !== 0) {
    return { enabled: true, held, error: formatError(lsArgs, lsRes) };
  }

  if (lsRes.stdout.trim() !== '') {
    const pullArgs = ['pull', '-q', '--rebase', '--autostash', remote, branch];
    const pullRes = await run(pullArgs);
    if (pullRes.exitCode !== 0) {
      await run(['rebase', '--abort']);
      return { enabled: true, held, error: formatError(pullArgs, pullRes) };
    }
  }

  const headRes = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  if (headRes.exitCode !== 0) {
    return { enabled: true, held, error: '' };
  }

  const pushArgs = ['push', '-q', '-u', remote, 'HEAD'];
  const pushRes = await run(pushArgs);
  if (pushRes.exitCode !== 0) {
    return { enabled: true, held, error: formatError(pushArgs, pushRes) };
  }

  return { enabled: true, held, error: '' };
}
