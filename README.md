# triforce-mods

Six [Claude Code](https://claude.com/claude-code) plugins I use every day: a model and effort router, automatic
session handoff, a panel for watching delegated work, an `agy` (Antigravity CLI) workflow, and a mod updater.
MIT licensed, see [LICENSE](LICENSE). Credits for borrowed code are at the bottom.

| Plugin | What it does |
| --- | --- |
| [`model-router`](model-router) | Classifies each turn (mechanical, ordinary, hard) and routes reasoning effort to match; can also switch the model. Logs every decision, never prompt text. |
| [`cache-keeper`](cache-keeper) | Cache Keeper plus auto handoff: writes a session handoff from the warm cache shortly before it expires. Optional handoff sync between machines through your own private git repo. |
| [`session-capture`](session-capture) | Writes a small handoff after every reply (from context-mode's database plus git, no model call) and gives the newest one to the next fresh session in the same project. |
| [`cerebro-panel`](cerebro-panel) | `/cerebro` pane: live and recent swarm runs, direct `agy --print` calls and sub-agents, plus Gemini and Claude quota. |
| [`agy`](agy) | Rules and spec-driven dispatch for `agy` as a skill, `mini_cerebro.py` (a stdlib swarm runner with executed checks, a manifest linter and live-run registration) and `agy-print.js` (a call logger). |
| [`mods-sync`](mods-sync) | At session start, pulls this repo and any other repos you list, then updates the installed plugins. |

## Install

1. Install [Claude Code](https://claude.com/claude-code) and [git](https://git-scm.com/).
2. Add the marketplace and install what you want:

```sh
claude plugin marketplace add ChiefD425/triforce-mods
claude plugin install <plugin>@triforce-mods
```

3. Restart Claude Code. Plugins load in the next session.

To update later: `claude plugin marketplace update triforce-mods`, then `claude plugin update <plugin>@triforce-mods`
(`mods-sync` does this at session start).

## Requirements

Every plugin needs Claude Code. Some need more:

| Plugin | Needs |
| --- | --- |
| `agy` | The `agy` CLI, installed and signed in; Python 3 for `mini_cerebro.py`; Node for `bin/agy-print.js`; git for worktrees. |
| `cerebro-panel` | Nothing required, but it only shows something useful with `agy`. It reads runs and calls from `~/.cerebro/`, and its Gemini quota card runs `agy --print /quota` every minute. |
| `session-capture` | Python 3, git, and the [context-mode](https://github.com/mksglu/context-mode) plugin (it reads its database). |
| `mods-sync` | git and the `claude` CLI, with this repo cloned at `~/triforce-mods` or `~/.claude/triforce-mods`. |
| `cache-keeper` | Nothing, unless you turn on handoff sync (git). |
| `model-router` | Nothing. |

Checked by reading the code and running each plugin's tests (`claude plugin test <dir>` for the TypeScript
plugins, `python3 scripts/test_mini_cerebro.py`, `python3 -m unittest discover -s tests` in `session-capture`,
`node --test tests/sync.test.mjs` in `cache-keeper`). Not yet run on a clean machine.

## Syncing handoffs between machines

Off by default. `cache-keeper` syncs its handoffs only when its handoffs folder is itself a git repository with a
remote. Create an empty **private** repository of your own, then run this once on each machine. The repository
needs no setting in this one.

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

## About `agy`

`agy` and `cerebro-panel` run the unmodified Antigravity CLI headless, which Google's
[terms](https://antigravity.google/terms) allow (clause 6, as of December 2026). They never read or forward its
credentials. The same terms ban using Antigravity's OAuth tokens outside its runtime and using it as a raw model
proxy for another agent loop, so don't build either on top of these. Check the terms yourself before you rely on
this.

## Credits and licences

- `cache-keeper` is [Nate Herk's Cache Keeper](cache-keeper/LICENSE) (MIT) with my auto-handoff and sync added.
  What I changed is listed in [cache-keeper/CHANGES.md](cache-keeper/CHANGES.md).
- `cerebro-panel` also recognises runs from Nate B Jones's
  [Ringer](https://github.com/NateBJones-Projects/ringer) (`ringer.py`). Ringer is licensed under
  PolyForm Shield 1.0.0, is not included here, and is separate from `mini_cerebro.py`, which is my own code.
- Everything else is MIT, copyright Fred Deichler.
