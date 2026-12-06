export type Reading = { percent: number; tokens: number; window: number }

declare module 'claude-code' {
  interface PluginState {
    'context-weather': { now: Reading | null; history: number[] }
  }
}
