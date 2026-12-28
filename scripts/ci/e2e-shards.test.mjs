import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SHARDS, specFiles, split } from './e2e-shards.mjs'

const root = new URL('../../', import.meta.url)
const script = fileURLToPath(new URL('./e2e-shards.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

test('the mock suite runs four shards and the stack suite three', () => {
  assert.deepEqual(SHARDS, { mock: 4, stack: 3 })
})

test('every browser spec outside the packaging job runs in exactly one shard of each suite', () => {
  const onDisk = readdirSync(new URL('tests/e2e/', root), { recursive: true })
    .filter(name => /\.(spec|test)\.[cm]?[jt]sx?$/.test(name))
    .map(name => `tests/e2e/${name.replaceAll('\\', '/')}`)
    .filter(file => !file.startsWith('tests/e2e/company-install/')).sort()
  assert.ok(onDisk.length)
  for (const [suite, count] of Object.entries(SHARDS)) {
    const printed = Array.from({ length: count }, (_, index) => {
      const result = run(suite, `${index + 1}/${count}`)
      assert.equal(result.status, 0, result.stderr)
      const files = result.stdout.trim().split('\n')
      assert.ok(files[0], `${suite} shard ${index + 1} is empty`)
      return files
    })
    assert.deepEqual(printed.flat().sort(), onDisk, suite)
  }
})

test('splits by time, and a file without a time counts as an average one', () => {
  const seconds = { a: 100, b: 60, c: 50, d: 10 }
  assert.deepEqual(split(['a', 'b', 'c', 'd'], 2, seconds), [['a', 'd'], ['b', 'c']])
  assert.deepEqual(split(['a', 'd', 'new'], 2, seconds), [['a'], ['d', 'new']])
})

test('a wrong suite or shard fails instead of printing nothing, which would run everything', () => {
  const wrong = Object.entries(SHARDS).flatMap(([suite, count]) => [
    [suite], [suite, `0/${count}`], [suite, `${count + 1}/${count}`], [suite, `1/${count + 1}`],
  ])
  for (const args of [[], ...wrong, ['other', '1/3']]) {
    const result = run(...args)
    assert.notEqual(result.status, 0, args.join(' '))
    assert.equal(result.stdout, '', args.join(' '))
  }
  assert.deepEqual(specFiles(), [...specFiles()].sort())
})

test('the workflow runs every shard, and the gate waits for every one', () => {
  const workflow = readFileSync(new URL('.github/workflows/ci-e2e.yml', root), 'utf8')
  const gate = readFileSync(new URL('scripts/ci/playwright-gate.mjs', root), 'utf8')
  for (const [suite, count] of Object.entries(SHARDS)) {
    const job = workflow.split(/^  (?=\w+:$)/m).find(block => block.startsWith(`${suite}:`))
    const numbers = Array.from({ length: count }, (_, index) => `${index + 1}/${count}`)
    assert.ok(job.includes(`shard: [${numbers.join(', ')}]`), `${suite} matrix`)
    assert.ok(job.includes(`node scripts/ci/e2e-shards.mjs ${suite} \${{ matrix.shard }}`), `${suite} run`)
  }
  assert.match(gate, /SHARDS\.mock/)
  assert.match(gate, /SHARDS\.stack/)
})
