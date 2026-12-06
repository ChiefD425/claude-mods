# triforce-mods

triforce-mods is a [Claude Code](https://claude.com/claude-code) plugin marketplace. Eight plugins that set reasoning effort per turn, write session handoffs, show delegated agent work in a panel, and optionally run the Antigravity CLI (`agy`) as a checked worker.

Each plugin installs on its own, so take what you want. Only `agy` needs the Antigravity CLI. The other seven work without it, and `cerebro-panel` shows its Gemini parts only if the CLI is there.

## Why

Easy turns ran at hard-turn effort, and new chats started from nothing. Work I handed to other agents stayed invisible until it finished. These plugins fix both. The handoff idea started with [a blog post I wrote in April](https://triforceagility.com/blog/the-session-handoff-my-new-favorite-skill).

Numbers from my two machines, counted with `python mini_cerebro.py stats`. Since July 8th, 2026:

- 415 swarm tasks finished.
- 372 passed their check.
- 327 of those passed on the first try, and the other 45 passed on the retry.
- 43 failed.
- 12 more never finished, so I left them out.
- On my main machine, cache-keeper has written 139 handoff files.

The counts per machine live in [stats.json](stats.json). That is one person's workload, not a benchmark. The runs on my main machine started under Ringer and moved to `mini_cerebro.py`. Nearly all of them used `agy`.

## Install

```sh
claude plugin marketplace add ChiefD425/triforce-mods
claude plugin install model-router@triforce-mods
claude plugin list
```

The list should show `model-router@triforce-mods` as enabled. Claude Code may say "options not yet set". Every option has a default, and `/plugin configure model-router@triforce-mods` changes them. Restart Claude Code so the plugin loads. Swap `model-router` for any plugin below.

## The plugins

| Plugin | What it does | Needs |
| --- | --- | --- |
| [`model-router`](model-router) | Sorts each turn by difficulty (mechanical, ordinary, hard) and sets reasoning effort to match. Logs every decision to `~/.claude/mods/model-router/`, never prompt text. It can switch the model too. That is off by default, because a model switch resets the prompt cache. `node model-router/scripts/savings.mjs` totals what your subagents cost against the main model. | Nothing |
| [`cache-keeper`](cache-keeper) | Nate Herk's Cache Keeper plus my auto handoff. Before the prompt cache expires, an idle chat over 150k tokens writes its own handoff. `/handoff` writes one on demand, so you can clear the chat and pick up from it. `/cache autohandoff on\|off` flips the automatic one. [Sync between machines](#syncing-handoffs-between-machines) is optional. | Nothing, or git if you sync |
| [`session-capture`](session-capture) | Writes a small handoff after every reply. It reads context-mode's database and git, with no model call. The next fresh chat in the same project gets the newest one. Automatic. | Python 3, git, the [context-mode](https://github.com/mksglu/context-mode) plugin |
| [`cerebro-panel`](cerebro-panel) | `/cerebro` shows or hides a pane: Claude sub-agents, live and recent swarm runs, Claude usage. With `agy` installed it also lists direct `agy --print` calls as "Gemini subagents" and shows Gemini quota. It opens itself at session start. `/cerebro resume [n]` puts a saved handoff in the prompt box. | Nothing. It works without `agy`, and the Gemini parts need it. Reads `~/.cerebro/` |
| [`agy`](agy) | Rules and spec-driven dispatch for `agy`, as a skill. `agy-print.js` logs each call for the panel. [`mini_cerebro.py`](agy/skills/agy/scripts/mini_cerebro.py) is a swarm runner that trusts a task only when its check command exits 0. Set `engine_cmd` to drive another worker CLI. `python mini_cerebro.py lint swarm.json` checks a manifest. `python mini_cerebro.py swarm.json --max-parallel 2` runs it. `python mini_cerebro.py stats` sums up your finished runs. [`example-swarm.json`](agy/skills/agy/scripts/example-swarm.json) is a starting manifest. | The `agy` CLI (installed and signed in), Python 3, Node, git |
| [`mods-sync`](mods-sync) | At session start, in the background, pulls `~/triforce-mods`, `~/.claude/triforce-mods` and any clone listed in `~/.config/mods-sync/repos` (one path per line). Then it refreshes this marketplace and updates your installed plugins. Updates apply next session. | git, the `claude` CLI |
| [`context-weather`](context-weather) | A band above the prompt that shows how full the context window is, as weather. | Nothing |
| [`litedoc`](litedoc) | Optional. A skill that converts each PDF to Markdown once with [litedoc-cli](https://github.com/0xovo/LiteDoc), then reads the `.md` from then on. The Markdown costs far fewer tokens than the PDF. In my test a 28-page, 1.7 MB report became 72 KB of Markdown in 5 seconds. Image-only PDFs, like slide decks exported as pictures, need `--ocr`. | `litedoc-cli` (`pip install litedoc-cli`) and Playwright's Chromium |

To turn `model-router`, `session-capture` or `cerebro-panel` off in every chat, add `{"model-router": false}` (or the plugin's name) to `~/.claude/mods/switches.json`.

## Status and limits

- I built these for my own setup. I develop and test on Linux. The test suites and `claude plugin validate` pass. Windows paths are covered by mocked tests only.
- `model-router`, `mods-sync`, `litedoc` and `context-weather` installed cleanly from this repo. The other four haven't been installed on a clean machine.
- `agy` is only useful with the Antigravity CLI, and `cerebro-panel` shows its Gemini parts only with it. `session-capture` does nothing without context-mode.
- Run the tests from the repo root: `claude plugin test cerebro-panel` (also `model-router`, `session-capture`), `python3 -I agy/skills/agy/scripts/test_mini_cerebro.py`, `python3 -m unittest discover -s session-capture/tests`, `node --test cache-keeper/tests/sync.test.mjs`, `node --test model-router/scripts/savings.test.mjs`.

## Syncing handoffs between machines

Optional, and off by default. `cache-keeper` syncs handoffs only when its handoffs folder is a git repository with a remote. Make an empty **private** repo of your own, then run this once on each machine. This repository needs no setting.

Windows (PowerShell):

```powershell
$d = "$HOME\.claude\mods-data\cache-keeper\handoffs"; New-Item -ItemType Directory -Force $d | Out-Null; git -C $d init -b main; git -C $d remote add origin <your-private-repo-url>
```

macOS and Linux:

```sh
d="$HOME/.claude/mods-data/cache-keeper/handoffs"; mkdir -p "$d" && git -C "$d" init -b main && git -C "$d" remote add origin <your-private-repo-url>
```

git must already be able to commit and reach the repo without prompting. Sync runs at session start and after each saved handoff. Handoffs that match a secret pattern stay local. The check misses unlabelled secrets, and everything else in a handoff gets uploaded. Keep the repo private.

## About `agy` and Google's terms

`agy` and `cerebro-panel` run the unmodified Antigravity CLI headless. Google's [terms](https://antigravity.google/terms) allow that (clause 6, as of December 2026). Neither reads or forwards its credentials. The terms ban using Antigravity's OAuth tokens outside its runtime, and using it as a raw model proxy for another agent loop. Don't build either on these plugins. Read the terms yourself before you rely on this.

## About

I'm Fred Deichler, a Delivery Excellence Lead with over 20 years of helping teams navigate change and deliver value. I'm a Scrum Master and Agile Coach by background. I replace delivery guesswork with flow metrics and probabilistic forecasting, and I help teams turn individual AI habits into shared practice.

I believe growth never stops, for teams and individuals alike. I focus on the small, intentional actions that lead to lasting success.

I write and speak about agile and AI adoption, and my site is [triforceagility.com](https://triforceagility.com). You can find me on [LinkedIn](https://www.linkedin.com/in/freddeichler). These plugins started as my own setup, and I use all of them.

## Credits and licence

- `cache-keeper` is [Nate Herk's Cache Keeper](cache-keeper/LICENSE) (MIT) with my auto handoff and sync added. [cache-keeper/CHANGES.md](cache-keeper/CHANGES.md) lists what I changed.
- `cerebro-panel` also recognises runs from Nate B Jones's [Ringer](https://github.com/NateBJones-Projects/ringer). Ringer is PolyForm Shield 1.0.0 and isn't included here. `mini_cerebro.py` is separate code of mine.
- `litedoc` wraps 0xovo's [LiteDoc](https://github.com/0xovo/LiteDoc) (MIT). You install that separately. The skill instructions are mine.
- Everything else is MIT, copyright Fred Deichler. See [LICENSE](LICENSE).

Report bugs as [GitHub issues](https://github.com/ChiefD425/triforce-mods/issues).
