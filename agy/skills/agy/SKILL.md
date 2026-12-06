---
name: agy
description: Use before delegating any coding, review or plan-review work to agy (Google's Antigravity CLI) or running a mini_cerebro swarm - one-shot agy calls, swarm manifests, choosing model and effort, writing the spec, verifying agy's diffs, handling the agy quota. Holds the agy rules, the spec-driven dispatch method, the swarm runner (scripts/mini_cerebro.py) and its checks.
---

# agy rules

**Claude calls agy directly (2026-12-01).** Google's [terms](https://antigravity.google/terms) and
[FAQ](https://antigravity.google/docs/faq) permit running the unmodified CLI headless as a subagent of another
harness. Still banned: using Antigravity's OAuth tokens or credentials outside the official runtime, modifying
or bypassing the runtime, using agy as a raw model proxy for another agent loop, and sharing entitlements.

Make `--print` calls through this plugin's logging wrapper, so they show in Cerebro, and run them from the
project folder. `<wrapper>` is `bin/agy-print.js` in this plugin; write the real full path. The wrapper adds
`--output-format json` itself.

    node <wrapper> --dangerously-skip-permissions --model gemini-4-hydrogen-<effort> --print-timeout 20m --print "@/path/spec.md" < /dev/null

`agy` is Google's Antigravity CLI (successor to Gemini CLI). It reads `GEMINI.md`, not `CLAUDE.md`.
This file is the rule; `playbook.md` beside it is the how. The swarm runner and its checks are in
`scripts/` beside this file (`scripts/mini_cerebro.py`, `scripts/check_fix.py`, `scripts/check_report.py`,
`scripts/example-swarm.json`).

One rule set for Windows and Linux/macOS. **[WIN]** marks Windows-only parts and **[UNIX]** Linux/macOS-only
parts. `mini_cerebro.py` is the swarm runner on both.

## Division of labor

- Coding tasks: Claude specs, agy implements, Claude code-reviews the diff. Authoring and review stay in
  separate lanes; never self-approve.
- Claude does not write implementation code directly. Exceptions: config-only edits (JSON, YAML, env),
  `CLAUDE.md` / `AGENTS.md` updates, and trivial one-file, few-line, obvious edits.
- Reading, searching, git and prose written from your own context never need agy.
- Delegated work that touches docs must name the docs standard to follow (your project's, if it has one) and
  give its path.

## Spec-driven dispatch

Claude writes the spec; agy implements. agy does not explore the repo or design the API. One spec per
call, in a file passed with `--print "@path"`, holding:

- the exact functions, signatures, types and data formats, with the relevant source excerpt inlined;
- a table of edge cases and expected behaviour, and named test cases with inputs and expected outputs;
- the files it may edit, and the command that proves it is done. Tell agy to edit only and not run that
  command: you run it. A spec that told agy to run a test command made one call hang for 10 minutes and
  get cut off with no edits; the same spec without the instruction finished in minutes.

**Scope small.** One file, one function or hook, aim under ~150 lines of output (300-500 is a hard
ceiling, not a target); split anything bigger into several calls. Measured 2026-10-22: a 70-line
function 78k tokens, a 30-line hook 42k, a 160-line swap 129k; a 370-line module 347k, a five-file new
mod 421k, and old-style ~40-line calls that ran their own tests 0.4-1.9M. Each call has a floor of
~75-125k (agy reading its context), so fewer, bigger calls do not save: smaller ones land first try. Cost tracks the
size of the change, not how the spec quotes the code: two feature-sized cerebro-panel changes cost 550k
tokens (regions named by line) and 541k (regions quoted verbatim), against 45k-79k for small specced
edits. Quote the regions anyway (it kept agy inside the five allowed edits), and check that the requested
tests exist, not only that the suite passes: one call skipped them entirely.
A feature-sized call can run past 10 minutes (cerebro-panel 0.6.0: 424 s and over 590 s), longer than a
foreground Bash call allows; run those through a backgrounded `mini_cerebro.py`. For mods, tell the spec
that `$` may only be passed to functions in the same file (`claude plugin validate` rejects passing it
across an import), so store helpers that take `$` live in `register.tsx`.

Put the tests in the spec as finished code for agy to paste, not as descriptions to turn into tests. The 2026-10 cerebro-panel/switchboard round
broke both rules (specs said "run `claude plugin test` until it passes" and described tests in prose):
the smallest call, three short edits plus three tests, cost 179k; feature calls 347k-421k; one call
wrote tests that could not pass (no `mock.clock(on)`, data seeded with a setter the mounted pane never
sees) and burned 1.27M over two attempts. Test-kit facts belong in every mod spec: install
`mock.clock(on)` before mounting a Pane that polls; seed data through hook calls, since a test's
import is a different module instance from the loaded plugin; a Pane mounts once per test; `$.fs`
does not exist in tests.
A worktree call's spec must name the main checkout as off-limits ("never write under
`<main checkout path>`"): one spec without that line had agy edit the main checkout
instead of its worktree. Specs that kept it stayed in scope.

Why: in a 2026-10 large port, ~2 KB "port X faithfully" specs cost 175k-1.16M tokens per call. About
44% of the spend went on review-fix rounds for behaviour a spec could have listed, and four parallel
workers exhausted the Gemini window overnight. The first spec-driven calls afterwards cost 45k-79k
tokens, one minute each, first try. Cost tracks discovery and build/test loops, not effort level.

## Model and effort

- Default model `gemini-4-hydrogen-<effort>` (replaced `gemini-3.8-flash-*` 2026-11-12; Hydrogen
  also has `xhigh`, unused). Effort is Claude's judgement of that task's difficulty
  once it is specced, not a category rule. A good spec makes most work `medium`; `low` for exact
  mechanical edits. Say the choice and why per task. Default by class: mechanical or
  one well-specified transform `low`, coding against a spec or moderate reasoning `medium`.
  **Genuinely hard work (T4: concurrency, bit-exact numerics, awkward platform APIs, anything the
  spec cannot de-risk) goes to `gemini-4-neon-medium`**, not Hydrogen-high; neon-high only if
  medium fails. Plan reviews also run on Neon, next bullet.
- **Plan and spec reviews run on `gemini-4-neon-medium`** (Gemini 4 lineup of 2026-11-18: Neon sits
  between Hydrogen and Carbon; Artificial Analysis index 61 vs Carbon 60 and Hydrogen 54; $3 in /
  $15 out per M tokens; faster than Carbon; agy IDs `gemini-4-neon-low|medium|high|xhigh`).
  Neon-high only when a review genuinely needs it, and say why first. Ask for a terse review ("at
  most 8 findings, one line each") to cap output. Neon is paid-tier in Antigravity and its quota is
  unmeasured, so keep it to reviews and escalations, never a swarm, and handle a quota error as below.
- **Carbon and Argon are separate models** in `agy models`, each with its own IDs
  (`gemini-4-carbon-*`, `gemini-4-argon-*`). Neon replaces Argon here, so don't use Argon. Neon beats
  Carbon on quality and speed: use Carbon only for the hardest long-horizon or deep-research job Neon
  fell short on, and ask the user first.
- Escalate implementation from Hydrogen to `gemini-4-neon-medium` only if Hydrogen is visibly struggling on
  that task. (`gemini-3.1-pro-high` is gone from `agy models`.)
- agy also serves `claude-sonnet-5-5-*` and `claude-opus-5-5-*` on a separate, small quota: two
  Sonnet-medium calls (79k + 45k tokens) used 22% of its 5-hour and 11% of its weekly window. They are
  an emergency fallback for one small, specced call when the Gemini window is spent. Ask the user before
  more than one; never a swarm or a review loop.
- Quota: through `mini_cerebro.py` a spent window shows as `rc=3` with 0 or ~7k tokens and no
  response, not as an error message; a tiny probe call may still answer. A 2026-10-22 session spent
  about 11-12M Flash tokens in one day, over half on old-style specs, and emptied the window.
- Quota: a spent Gemini window answers `"status":"ERROR"` with "Individual quota reached ... Resets in
  XhYmZs". Schedule the relaunch after that time; do not retry into it. Probe before a big wave, and
  default `mini_cerebro.py` to `max_parallel` 2.
- `agy models` lists IDs. Prepend a one-line class hint: `[C-coding] <task>`.

## Call patterns

`agy-print.js` (either wrapper) runs `agy update` before each call, and `mini_cerebro.py` once before a
swarm that uses its default command. A failed update warns on stderr and runs the installed version.
Calls that bypass them (`-c` / `--continue`) do not update: run `agy update` first.

Edit work (agy reads and writes files), stdin closed:

    agy --dangerously-skip-permissions --model gemini-4-hydrogen-<effort> --output-format json --print-timeout 20m --print "@C:\path\spec.md" < NUL

`--output-format json` prints one JSON object at the end (`status`, `response`, `usage` with input,
output, thinking and cache-read tokens). Always pass it: it is the only way to see where tokens went.

Plan or review only (inline the files, no tools):

    agy --model gemini-4-neon-medium --print-timeout 20m --print "Do not use tools. <ask>. End with APPROVED or NEEDS-WORK.

    <file contents inlined>" < NUL

In PowerShell there is no `<` redirect: use `cmd /c "agy ... < NUL"` or call from Python with
`stdin=subprocess.DEVNULL` (what `mini_cerebro.py` does). Prefer Python/`mini_cerebro.py` for anything long.

**The logging wrapper.** A bare `agy --print` computes token usage and then throws it away unless
`--output-format json` is passed. Run every `--print` call as `node <wrapper> <the same args>` instead of `agy`
(`< /dev/null`, `--print-timeout 20m` and the rest unchanged). The wrapper, `bin/agy-print.js` in this plugin,
forces `--output-format json` itself, logs each call to `~/.cerebro/agy-calls.jsonl` (the cerebro-panel's
direct-call list) and prints only the response text, so do not add `--output-format json`. `-c` / `--continue`
calls persist to agy's own conversation DB and need no wrapper. The wrapper sends nothing to any server.

## Hard rules

1. **ALWAYS close stdin** (`< /dev/null`). Without it `--print` silently drops stdout on non-TTY
   callers. This is the main cause of random empty output. **[WIN]** `< NUL` in cmd, `stdin=DEVNULL`
   in Python.
2. **Never pipe text into agy.** Piped stdin does not reach the model ("no bundle received").
3. **Never run a bare agy call backgrounded** (the Bash tool's `run_in_background`): it returns empty
   output and persists no work. Run it foreground inside a timeout (Linux `timeout 580 agy ...`;
   Windows: a Python `subprocess` timeout, as `mini_cerebro.py` does). A runner that spawns agy itself
   with stdin closed and output captured does not hit this, so backgrounding `mini_cerebro.py` for a
   long swarm is correct (foreground Bash caps at 10 minutes). Then trust `results.json` and
   `logs/<key>.log`, not the Bash tool's output.
4. **Pass `--print-timeout 20m`** (default is 5m). The stdin rule is the real fix for empty output.
5. **Check for empty output after every call.** Retry once, then make the edit directly.
6. **Scope each call to one file or one tightly bounded concern.** Decompose multi-file features first.
7. **Run agy calls sequentially.** Never two agy Bash calls in the same message (one backgrounds or
   times out). This is about the Bash tool, not about agy: parallelism is fine through a swarm (the
   runner manages the processes) or through separate sessions. For 2+ independent tasks use a swarm
   instead of serial calls. (Same rule as in `CLAUDE.md`.)
8. **Headless agy cannot prompt for approval**, so file reads are auto-denied
   (`jetski: no output produced - a tool required the "command" permission`). Three ways around it:
   a. inline the content in the prompt (best for reviews; about 83 KB worked; one argv tops out near
      128 KB on Linux);
   b. `--dangerously-skip-permissions` (required whenever it must edit);
   c. `--mode plan` together with skip-permissions, for read-only exploration (suggested by
      `agy --help`, unverified).
   **[WIN]** CreateProcess caps a command line at about 32K characters (Linux allows about 128K), so big
   inlined bundles must go in a file (see 9).
9. **Long or snippet-heavy prompts:** write them to a scratch file and use `--print "@C:\path\prompt.md"`.
   Inline backticks and quotes have broken shell substitution mid-session. **[WIN]** test the `@file`
   form on a small file first to confirm it works on this build.
10. **`--agent <name>` is a silent no-op in headless `--print` mode** (confirmed broken as of 1.1.13).
    Put scope reminders in the prompt.
11. **Raw reasoning can leak** into the printed response ("thought ..."). Read to the end for the verdict.
12. **`-c` / `--continue` resumes the last conversation.** Never share one conversation across parallel
    sessions via `-c`. One-shot `--print` calls share no state, so separate sessions cannot corrupt
    each other and are safe to run in parallel (this is conversation state; rule 7 is about the Bash tool).
    If bursts cause 429s, serialize with `flock ~/.agy.lock <cmd>`; do not add it preemptively.
    **[WIN]** there is no `flock`: serialize by running calls one at a time, or `mini_cerebro.py
    --max-parallel 1`.

## Verifying agy's work

After every run:

- `git diff` to confirm it did what was asked. If it returned empty or wandered, make the edit directly.
- Keep the diff out of Claude's context: start with `git diff --stat`, compare agy's output against the
  spec mechanically (extract the spec's code block and `diff` it against the added lines; "verbatim" or
  just the differing lines), and read only hunks that differ. Never paste a whole diff into the
  conversation: re-reading it at every later step is Claude's biggest cost on an agy round.
- `git status` over the **whole tree**, not just the named file: scope-creep damage has landed outside
  the named file twice.
- agy has repeatedly built overreaching workarounds (env hacks, edits to global config, global
  test-suite patches) instead of fixing the root cause. Diff-review against the literal ask.
- Re-verify self-reported test results yourself in a stripped environment (Linux
  `env -i PATH="$PATH" HOME="$HOME" <cmd>`; Windows: a child process started with only `PATH` and
  `USERPROFILE`, or `python -I`).
- Scope agy's cwd to the target directory, and commit protected files before dispatching so they are
  hash-checkable and restorable.
- Risky logic (concurrency, subprocess lifecycle): hand-write and verify the fix yourself first, then
  have agy apply it byte-for-byte and commit.
- Plan-review findings from Flash mix real catches with false positives (claimed missing imports that
  existed). Check each finding against the code before folding it into a plan. A second reviewer that
  can run scratch code caught a real blocker agy missed.
- Prefer sonnet over opus for delegated code-review subagents; opus only for genuinely high-risk diffs.
  An independent review after each swarm wave found real bugs every time in that port; budget for it.
- Never point parallel worktrees at one build output folder (`CARGO_TARGET_DIR` and the like): the
  same crate name means builds overwrite each other and a check tests another task's code. Confirm the
  test list (`cargo test -- --list`) shows the task's own tests before trusting a pass.
- Git-ignored files (vendored DLLs, models) do not exist in a worktree, so tests that need them skip
  quietly and "pass". Look for skip lines, and rerun those tests on the main checkout.

## Plan-first loop (non-trivial coding work)

- Write the plan to a file (`docs/plans/<name>.md`). Iterate it with agy as reviewer (inline content,
  "PLAN REVIEW ONLY. Do not use tools. ... End with APPROVED or NEEDS-WORK").
- Each round: integrate every blocker and should-fix, bump a status line, re-ship.
- Convergence is the stop condition, not a round count. Two rounds is a floor.
- Stop when a round yields no BLOCKER and no SHOULD-FIX. A nit-only round counts as converged; log the
  nits as "accepted - implementer notes" and mark the plan FINAL.
- Nits (no new round): error handling on an obvious read, mkdir/cleanup hygiene, regex polish, wording,
  "document that ...". Round-worthy (new round): wrong facts, missing failure modes, ordering hazards,
  anything that changes what gets built.
- Hard cap about 6-7 rounds. If not converged, stop and surface the open disagreements as decisions.
- An empty, truncated or errored reviewer response is not a finding: retry once, else count the round
  as "no material findings" and say so.
- Skip the loop for trivial one-file changes where the approach is obvious.
- Two or more independent tasks: a Cerebro swarm (parallel workers) instead of serial agy calls. Single
  task: plain agy. **[WIN]** use `mini_cerebro.py`; see `playbook.md`.

## Gemini API (if you call the API directly, not the CLI)

Never send `temperature`, `top_p`, `top_k` or `thinking_budget` (deprecated 2026-10-06; future models
error). Set `thinking_level` (`minimal|low|medium|high`) or omit it; `reasoning_effort` on the
OpenAI-compatible endpoint is accepted. Local llama.cpp/Ollama still take `temperature`.

## Notes

- `mini_cerebro.py` encodes rule 1 (stdin closed), rule 4 (`--print-timeout 20m`), rule 8b
  (`--dangerously-skip-permissions`), and rule 3 only in the sense that agy runs as a foreground child
  it fully manages. It also does one retry with the check output injected; that is the script's retry
  loop, not rule 5's fallback.
- It does **not** encode rule 6 (scope per call; that is on whoever writes the manifest), rule 5's
  "then make the edit directly" (the orchestrator's call; the script just reports FAIL), or an
  explicit empty-output check (an empty worker response only surfaces because `expect_files` or the
  check fails).
- It records each worker's token usage (total plus input/output/thinking/cache-read) in the run file,
  `results.json` and `logs/<key>.log`; `cerebro-panel` shows the split. It exports patches as UTF-8.
- A backgrounded `mini_cerebro.py` is a child of the Claude session: restarting the app kills it and
  can leave an agy worker running unsupervised. After a restart, read the run file, find orphans with
  `tasklist | findstr agy`, stop them with `taskkill /T /F /PID <pid>`, and rerun unfinished tasks
  into a fresh `workdir`.
