import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syncHandoffs, looksSecret } from '../hooks/sync.mjs'

const A = '2026-01-01-1000-demo-aaaaaaaa.md'
const B = '2026-01-02-1000-demo-bbbbbbbb.md'

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' })

function io(dir) {
  return [
    async args => {
      const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
      return { exitCode: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    },
    async name => readFileSync(join(dir, name), 'utf8'),
  ]
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'ck-sync-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bare = join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  const identify = dir => {
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'test@example.com')
  }
  const init = name => {
    const dir = join(root, name)
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    identify(dir)
    git(dir, 'remote', 'add', 'origin', bare)
    return dir
  }
  const remoteFiles = () => git(bare, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter(Boolean)
  return { root, bare, init, remoteFiles }
}

test('looksSecret', () => {
  assert.equal(looksSecret('wss://relay.example/?token=abc123def'), true)
  assert.equal(looksSecret('ghp_' + 'a'.repeat(36)), true)
  assert.equal(looksSecret('https://alice:hunter2@example.com/x'), true)
  assert.equal(looksSecret('-----BEGIN RSA PRIVATE KEY-----'), true)
  assert.equal(looksSecret('Set the Windows password to change that.'), false)
})

test('off when the folder is not a repository, has no remote, or is a subfolder of one', async t => {
  const { root, init } = setup(t)
  const plain = join(root, 'plain')
  mkdirSync(plain)
  assert.equal((await syncHandoffs(...io(plain))).enabled, false)
  const local = join(root, 'local')
  execFileSync('git', ['init', '-q', local])
  assert.equal((await syncHandoffs(...io(local))).enabled, false)
  const outer = init('outer')
  const inner = join(outer, 'handoffs')
  mkdirSync(inner)
  writeFileSync(join(inner, A), 'hello')
  assert.equal((await syncHandoffs(...io(inner))).enabled, false)
  assert.match(git(outer, 'status', '--porcelain'), /handoffs/)
})

test('two machines exchange handoffs, including one that already had files', async t => {
  const { init, remoteFiles } = setup(t)
  const one = init('one')
  writeFileSync(join(one, A), 'from one')
  assert.deepEqual(await syncHandoffs(...io(one)), { enabled: true, held: [], error: '' })
  const two = init('two')
  writeFileSync(join(two, B), 'from two')
  assert.equal((await syncHandoffs(...io(two))).error, '')
  assert.equal(readFileSync(join(two, A), 'utf8').trim(), 'from one')
  assert.equal((await syncHandoffs(...io(one))).error, '')
  assert.equal(readFileSync(join(one, B), 'utf8').trim(), 'from two')
  assert.deepEqual(remoteFiles().sort(), [A, B])
})

test('secrets and other files stay on this machine', async t => {
  const { init, remoteFiles } = setup(t)
  const one = init('one')
  writeFileSync(join(one, A), 'fine')
  writeFileSync(join(one, B), 'API_TOKEN=abc123')
  writeFileSync(join(one, 'notes.md'), 'private notes')
  const r = await syncHandoffs(...io(one))
  assert.deepEqual(r.held, [B])
  assert.equal(r.error, '')
  assert.deepEqual(remoteFiles(), [A])
  assert.equal(existsSync(join(one, B)), true)
})

test('unreachable remote reports an error and keeps the commit', async t => {
  const { root, init } = setup(t)
  const one = init('one')
  git(one, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
  writeFileSync(join(one, A), 'fine')
  const r = await syncHandoffs(...io(one))
  assert.equal(r.enabled, true)
  assert.notEqual(r.error, '')
  assert.match(git(one, 'log', '--oneline'), /handoff/)
})
