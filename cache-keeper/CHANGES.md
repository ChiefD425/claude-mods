# Changes

## 1.2.1: portable handoffs

- Handoffs use project-relative or `~/` paths and list unpushed work, so they hold up on another machine.
- The handoff button prefers this plugin's skill over another plugin's `session-handoff`.

## 1.2.0: opt-in handoff sync

- Handoffs sync through git only when the handoffs folder is its own repository with a remote ([setup](../README.md#syncing-handoffs-between-machines)). The address stays in that folder's `.git/config`, so this shared plugin holds none.
- A handoff that matches a secret pattern is never committed.
- Tests: `node --test cache-keeper/tests/sync.test.mjs`.

## Cache Keeper: auto handoff (2026-10-27)

- Before the cache expires, an idle chat over 150k tokens writes its own handoff from the warm cache. Setting: `/cache autohandoff on|off`.
- `y` on the band and `/handoff copy` copy the handoff to the clipboard.
- The cold-send guard offers Clear and continue with handoff and Copy handoff and cancel when a handoff is ready.
