# agy and Cerebro, for Claude Code on Windows

For a Claude Code instance driving `agy`, with Windows notes.
Two jobs: (1) how to drive `agy`, (2) how to run parallel, verified delegation with `mini_cerebro.py`.

Files next to this one:
- `scripts/mini_cerebro.py` - the stdlib-only Cerebro swarm runner, with `scripts/test_mini_cerebro.py` (`python scripts/test_mini_cerebro.py`).
- `scripts/example-swarm.json`, `scripts/check_fix.py`, `scripts/check_report.py` - a working manifest and two portable checks to copy from.

## 1. agy

`agy` is Google's Antigravity CLI, the successor to Gemini CLI. Use it as the cheap
implementation worker. Claude plans and reviews; agy types. The rule is that Claude
does not write source code directly, it delegates to agy and then reviews the diff. Keep that
split unless the user says otherwise.

First, confirm it exists and is signed in: `agy --version`, `agy models`.
If it is missing or not logged in, stop and tell the user; do not improvise another worker. Sign-in is
interactive, so the user has to do it.

It reads `GEMINI.md` for instructions, not `CLAUDE.md`.

### One-shot calls

Edit work (agy must read and write files, so permissions are skipped):

    agy --dangerously-skip-permissions --model gemini-4-hydrogen-medium --output-format json --print-timeout 20m --print "@spec.md"

Plan or review only (no tools; inline the files into the prompt, say "Do not use tools"):

    agy --model gemini-4-neon-medium --print-timeout 20m --print "Do not use tools. <ask>. End with APPROVED or NEEDS-WORK.\n\n<file contents>"

Without `--dangerously-skip-permissions`, headless agy cannot ask for approval, so any file read
is auto-denied and the output is `jetski: no output produced - a tool required the "command" permission`.

### Specs, model and effort

Write a spec per call before dispatching, and pick model and effort per task: see "Spec-driven
dispatch" and "Model and effort" in `SKILL.md` (including the small Claude-model quota).

### Rules that cost real debugging time

1. **Close stdin.** Headless agy silently drops output or hangs when stdin is a terminal. On Linux
   append `< /dev/null`. On Windows: `< NUL` in cmd.exe; PowerShell has no `<` redirect, so wrap it
   as `cmd /c "agy ... < NUL"`, or call it from Python with `stdin=subprocess.DEVNULL` (what
   `mini_cerebro.py` does). Never pipe text into it: piped stdin does not reach the model.
2. **Foreground only.** Never launch agy through a background/`run_in_background` mechanism. It
   returns empty output and persists no work. Wrap long calls in a timeout instead.
3. **Check for empty output after every call.** If it is blank, retry once, then do the edit yourself
   or tell the user.
4. **One file or one tight concern per call.** Large multi-file asks time out and wander.
5. **Command line length.** Windows caps a process command line at about 32K characters (Linux allows
   about 128K). A big inlined review bundle can fail outright. Write long prompts to a file and pass
   `--print "@C:\path\prompt.md"` (the `@file` form is a workaround for quoting breakage; try it on
   a small file first to confirm it works on this build). When calling from Python, pass an argv list,
   not a shell string, so you never fight cmd.exe quoting.
6. **Diff-review every run.** agy has repeatedly built overreaching workarounds (env hacks, edits to
   global config, test-suite patches) instead of fixing the root cause. After each call run
   `git status` over the WHOLE tree, not just the target file, then `git diff`. Commit files you want
   protected before dispatching so they are restorable.
7. **Re-verify its test claims yourself**, in a stripped environment where that is possible. Its
   "tests pass" is a claim, not evidence.
8. **Plan-review findings from Flash need checking.** It mixes real catches with false positives
   (claimed missing imports that were there, claimed missing cache refreshes that existed). Verify each
   against the code before folding it in.
9. **Raw reasoning can leak** into the printed response as "thought ...". Read to the end for the verdict.
10. **`--agent <name>` is a silent no-op in `--print` mode** (as of 1.1.13). Put scope reminders in the
    prompt text instead.
11. **Risky logic (concurrency, subprocess lifecycle):** write and verify the fix yourself first, then
    have agy apply it byte-for-byte.

Run `--print` calls through the bundled `bin/agy-print.js` in this plugin instead of `agy` (see "The logging wrapper" in `SKILL.md`).

### Plan-first loop for non-trivial work

Write the plan to a file, have agy review it (inline, no tools, `high` effort), fold in every
blocker/should-fix, re-ship. Stop when a round returns no blocker and no should-fix; nits do not
earn another round. Hard cap about 6 rounds, then surface the open disagreements to the user. Skip the
loop for one-file changes where the approach is obvious.

## 2. Swarms with mini_cerebro.py

`mini_cerebro.py` (stdlib Python 3, same code on Windows, macOS and Linux) fans independent tasks out to worker
CLIs in parallel, agy by default, each in its own directory or git worktree. It decides pass/fail by **executing
a check command**, not by believing the worker, and retries a failure once with the failure output injected.
A single task is just a one-task manifest, so use it for single tasks too.

### What mini_cerebro.py does

    python mini_cerebro.py swarm.json [--max-parallel N]

- Runs each task's worker (agy by default) in `<workdir>/<key>/`, stdin closed, killed after
  `timeout_s` (default 900). A timeout is a FAIL regardless of what the check says.
- Fails the attempt if any `expect_files` entry is missing or empty.
- Runs `check` in the task dir; exit 0 is the only thing believed. The check runs with the task dir
  as cwd, so reference the helper scripts as `python "{cerebro_dir}/check_fix.py" ...`: `{cerebro_dir}`
  expands to the folder holding `mini_cerebro.py`. A bare `python check_fix.py` will not be found.
- A task that errors (existing worktree dir, bad repo path) is reported as FAIL with the reason; the
  other tasks still run. Re-running into a `workdir` that still has `<key>/` worktrees fails those tasks
  on purpose: use a fresh `workdir`, or remove the old worktrees first (see "After the run").
- On failure, retries once with the check output appended to the spec.
- `worktrees: true` plus `repo` gives each task a detached git worktree. The worktree is kept
  after the run, and the worker's changes are exported to `<workdir>/<key>.patch`.
- Writes `<workdir>/results.json`, per-task logs in `<workdir>/logs/`, prints a PASS/FAIL table,
  exits 1 if anything failed.
- To use a different worker CLI, set `"engine_cmd"` in the manifest (argv list with `{spec}`,
  `{model}`, `{engine_args}` placeholders).
- `python mini_cerebro.py lint swarm.json` prints findings about the manifest and exits 1 if there are any. A normal
  run prints the same findings as warnings and carries on. Run it first.
- `python mini_cerebro.py stats [--runs-dir DIR] [--since YYYY-MM-DD] [--json]` summarizes saved run files: finished
  tasks, passes (first try and after a retry), failures and tokens. It reads `~/.cerebro/runs` by default.
- While a run is live it registers in `active-runs.json` next to `runs_dir`, and removes itself when it finishes.

#### Run publishing and cerebro-panel

mini_cerebro publishes live run files to `runs_dir` (default `~/.cerebro/runs`) as `<runs_dir>/<run_id>.json`. The file tracks run state, task statuses, attempts, elapsed time, pass/fail counts, and failure tails so the `cerebro-panel` mod can poll and visualize active swarms. Updates are written atomically at start, on task state changes, at completion, and every 20 seconds via a background heartbeat. Publishing is advisory and never fails a swarm. Each task and run also carries `tokens` and a `usage` split (input, output, thinking, cache_read), parsed from agy's `--output-format json` output; the panel shows them in its token cards.

### Turning a request into a swarm

1. **Decompose into independent tasks.** If two tasks must touch the same file, they are not
   independent; merge them or sequence them. Two or more independent tasks is the case for a swarm.
2. **Give each task an owner list.** Name the exact files or surface it may touch. For read-only
   review tasks, the only writable thing is its `report.md`.
3. **Write the spec as a contract**: boundary and owned files; the exact command to reproduce and the
   exact command that proves success; the output file and its required shape; hard rules (no invented
   facts, no commits, no edits outside the list). Underspecified specs are the main source of failures
   and of wasted tokens; the full spec checklist is in `SKILL.md`. `example-swarm.json` shows both a
   fix task and a review task.
4. **Write a check that can fail and says why.** A silent `exit 1` gives the retry nothing to fix
   against. The check runs under cmd.exe on Windows, so bash one-liners like `test "$(cat x)" = y`
   will not work. Write checks as small Python scripts (see `check_fix.py`, `check_report.py`) and
   call them through `{cerebro_dir}` as in `example-swarm.json`.
5. **Use `worktrees: true` for anything that edits a repo**, so parallel workers cannot collide.
   Use plain dirs for review and research tasks.
6. **Set model per task** by its difficulty once specced (`SKILL.md`), and keep `max_parallel` at 2
   unless the quota has room. Give every task its own build output folder.

Before running, `lint` flags: a missing, unfailable or silent check; an underspecified or pointer spec; worker
commits in worktree mode; an existing worktree folder; two tasks writing the same file; serial fan-out; and an
`engine` field the runner ignores.

### After the run

1. Read the table and `results.json`. For a FAIL, read `logs/<key>.log` before deciding anything.
2. Review each `<key>.patch` yourself (this is the review lane; agy does not review its own work), and
   rerun each task's tests yourself; check for tests that skipped because a git-ignored file was missing.
3. Apply the good ones with `git apply <key>.patch`.
4. Clean up: `git worktree remove --force <workdir>/<key>` for each task, then `git worktree prune`.
5. Report outcomes plainly: what passed, what failed and why, what you changed by hand.

## 3. When not to bother

Reading, searching, git operations, and writing prose
or docs from your own context never need agy or a swarm.
