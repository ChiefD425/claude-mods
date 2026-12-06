# triforce-mods

triforce-mods is a [Claude Code](https://claude.com/claude-code) plugin marketplace that sets reasoning effort per
turn, writes session handoffs for you, shows delegated agent work in a panel, and (optionally) runs the Antigravity
CLI (`agy`) as a checked worker.

Easy turns shouldn't run at hard-turn effort, a fresh chat shouldn't start from nothing, and work you hand to
other agents should be visible while it runs. These eight plugins are what I use for that every day. Each installs
on its own, so take only the ones you want. Only `agy` needs the Antigravity CLI; the other seven work without it, and
`cerebro-panel` shows its Gemini parts only if the CLI is installed.

## Why

Easy turns ran at hard-turn effort. New chats started from nothing. Work I handed to other agents was invisible until it finished. These plugins are my fix for each.

Numbers from my own machine, counted with `python mini_cerebro.py stats`. Since July 8th, 2026, 326 swarm tasks have finished. 294 passed their check, and 256 of those passed on the first try. The other 38 passed on the retry. 32 failed. 12 more never finished, so I left them out. cache-keeper has written 139 handoff files.

The counts per machine live in [stats.json](stats.json). That is one person's workload, not a benchmark. The runs started under Ringer and moved to `mini_cerebro.py`, and nearly all of them used `agy`.

## Install

```sh
claude plugin marketplace add ChiefD425/triforce-mods
claude plugin install model-router@triforce-mods
claude plugin list
```

The list should show `model-router@triforce-mods`, version 1.0.0, enabled. Claude Code may add "options not yet
set"; every option has a default, and `/plugin configure model-router@triforce-mods` changes them. Restart Claude
Code so the plugin loads. Swap `model-router` for any plugin below.

## The plugins

| Plugin | What it does | Needs |
| --- | --- | --- |
| [`model-router`](model-router) | Classifies each turn (mechanical, ordinary, hard) and sets reasoning effort to match. Logs each decision to `~/.claude/mods/model-router/`, never prompt text. It can also switch the model, but that is off by default because a model switch resets the prompt cache. | Nothing |
| [`cache-keeper`](cache-keeper) | Nate Herk's Cache Keeper plus auto handoff: before the prompt cache expires, an idle chat over 150k tokens writes its own session handoff. `/handoff` writes one on demand so you can clear the chat and continue from it; `/cache autohandoff on\|off` turns the automatic one on or off. Optional [sync between machines](#syncing-handoffs-between-machines). | Nothing; git for sync |
| [`session-capture`](session-capture) | Writes a small handoff after every reply, from context-mode's database plus git (no model call), and gives the newest one to the next fresh chat in the same project. Automatic. | Python 3, git, the [context-mode](https://github.com/mksglu/context-mode) plugin |
| [`cerebro-panel`](cerebro-panel) | `/cerebro` shows or hides a pane with Claude sub-agents, live and recent swarm runs, and Claude usage. With `agy` installed it also lists direct `agy --print` calls as "Gemini subagents" and shows Gemini quota. It opens itself at session start. `/cerebro resume [n]` puts a saved session handoff in the prompt box. | Nothing; it works without `agy`, and the Gemini parts appear only if `agy` is installed. Reads `~/.cerebro/` |
| [`agy`](agy) | Rules and spec-driven dispatch for `agy` as a skill, `agy-print.js` (logs each call for the panel), and [`mini_cerebro.py`](agy/skills/agy/scripts/mini_cerebro.py), a swarm runner that believes a task only when its check command exits 0 (set `engine_cmd` to drive another worker CLI). `python mini_cerebro.py lint swarm.json` checks a manifest; `python mini_cerebro.py swarm.json --max-parallel 2` runs it; `python mini_cerebro.py stats` sums up your finished runs. [`example-swarm.json`](agy/skills/agy/scripts/example-swarm.json) is a starting manifest. | The `agy` CLI, installed and signed in; Python 3; Node; git |
| [`mods-sync`](mods-sync) | At session start, in the background, pulls `~/triforce-mods`, `~/.claude/triforce-mods` and any clone listed in `~/.config/mods-sync/repos` (one path per line), then refreshes this marketplace and updates the installed plugins. Updates apply next session. | git, the `claude` CLI |
| [`context-weather`](context-weather) | A band above the prompt that shows how full the context window is, as weather. | Nothing |
| [`litedoc`](litedoc) | Optional. A skill that converts each PDF to Markdown once with [litedoc-cli](https://github.com/0xovo/LiteDoc), then reads the `.md` from then on, because the Markdown costs far fewer tokens than the PDF. | `litedoc-cli` (`pip install litedoc-cli`) and Playwright's Chromium |

To turn `model-router`, `session-capture` or `cerebro-panel` off in every chat, put `{"model-router": false}`
(or the plugin's name) in `~/.claude/mods/switches.json`.

## Status and limits

- I built these for my own setup. They are developed and tested on Linux. The test suites and
  `claude plugin validate` pass, but Windows paths are covered by mocked tests only, and only a clean install of
  `model-router` has been verified from this repo. The other five haven't run on a clean machine.
- `agy` is only useful with the Antigravity CLI; `cerebro-panel`'s Gemini parts only appear with it.
  `session-capture` does nothing without context-mode.
- Run the tests from the repo root: `claude plugin test cerebro-panel` (also `model-router`, `session-capture`),
  `python3 -I agy/skills/agy/scripts/test_mini_cerebro.py`,
  `python3 -m unittest discover -s session-capture/tests`, `node --test cache-keeper/tests/sync.test.mjs`.

## Syncing handoffs between machines

Optional, and off by default. `cache-keeper` syncs its handoffs only when its handoffs folder is itself a git
repository with a remote. Create an empty **private** repository of your own, then run this once on each machine.
This repository needs no setting.

Windows (PowerShell):

```powershell
$d = "$HOME\.claude\mods-data\cache-keeper\handoffs"; New-Item -ItemType Directory -Force $d | Out-Null; git -C $d init -b main; git -C $d remote add origin <your-private-repo-url>
```

macOS and Linux:

```sh
d="$HOME/.claude/mods-data/cache-keeper/handoffs"; mkdir -p "$d" && git -C "$d" init -b main && git -C "$d" remote add origin <your-private-repo-url>
```

git must already be able to commit and to reach the repository without prompting. Sync runs when a session starts
and after each saved handoff. Handoffs that match a secret pattern stay local, but the check misses unlabelled
secrets and everything else in a handoff is uploaded, so keep the repository private.

## About `agy` and Google's terms

`agy` and `cerebro-panel` run the unmodified Antigravity CLI headless, which Google's
[terms](https://antigravity.google/terms) permit (clause 6, as of December 2026). They never read or forward its
credentials. The terms ban using Antigravity's OAuth tokens outside its runtime and using it as a raw model proxy
for another agent loop, so don't build either on these plugins. Read the terms yourself before relying on this.

## About

I'm Fred Deichler. I write and speak about agile and AI adoption at [Triforce Agility](https://triforceagility.com). These started as my own setup, and I use all of them.

## Credits and licence

- `cache-keeper` is [Nate Herk's Cache Keeper](cache-keeper/LICENSE) (MIT) with my auto-handoff and sync added;
  [cache-keeper/CHANGES.md](cache-keeper/CHANGES.md) lists what I changed.
- `cerebro-panel` also recognises runs from Nate B Jones's [Ringer](https://github.com/NateBJones-Projects/ringer).
  Ringer is PolyForm Shield 1.0.0 and is not included here. `mini_cerebro.py` is separate code of mine.
- `litedoc` only wraps 0xovo's [LiteDoc](https://github.com/0xovo/LiteDoc) (MIT), which you install separately; the
  skill instructions are mine.
- Everything else is MIT, copyright Fred Deichler. See [LICENSE](LICENSE).

Report bugs as [GitHub issues](https://github.com/ChiefD425/triforce-mods/issues).
