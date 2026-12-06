# agy

The rules live in [skills/agy/SKILL.md](skills/agy/SKILL.md).

## Why not agy's Orchestrator

This plugin keeps calling one model per task instead of agy's built-in Orchestrator, which pairs a
planner model with a Hydrogen executor ([Google's model docs](https://antigravity.google/docs/models/)).

- **The planning is already done.** Claude writes the spec, agy edits, a check gates the result and
  Claude reviews. A second planner exploring the repo repeats work the spec exists to remove.
- **Model and effort stay our choice.** The probe below picked only a model name, and the
  conversation record names `gemini-4-neon-high` and `gemini-4-hydrogen-high`. Neon-high is a tier
  we otherwise use only on purpose.
- **Spend stays attributable.** The wrapper logs one model name per call, so an Orchestrator call
  cannot be split into planner and executor cost.
- **Hard tasks go to Neon directly.** Under Orchestrator, Hydrogen writes the code.

### Evidence

November 24th 2026, agy 1.5.16: the same spec (a duration-string parser with its rejection cases)
and the same check, run side by side in one Cerebro manifest.

| | `gemini-4-hydrogen-medium` | `gemini-pro-orchestrator-neon` |
|---|---|---|
| Result, first attempt | pass | pass |
| Tokens (input + output) | 21,833 | 43,777 |
| Time | 17.0 s | 41.9 s |

**Limits:** one run of one easy, fully specced task. It shows overhead on that kind of work and says
nothing about quality on hard or loosely specced tasks. Orchestrator was not tested there.

**Retest when** agy changes Orchestrator, or for a loosely specced, many-file job: give one task
`"model": "gemini-pro-orchestrator-neon"` and compare it with Hydrogen.
