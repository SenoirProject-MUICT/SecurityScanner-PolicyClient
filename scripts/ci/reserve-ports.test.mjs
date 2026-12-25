// Fixed ports that a throwaway Supabase publishes must not be handed out to outgoing connections.
// Linux allocates 32768-60999 for those, so a port in that range can be taken before Docker binds it.
// The runner reserves the list in scripts/ci/reserved-ports.txt, and every job that starts a stack does so first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (file) => readFileSync(path.join(root, file), 'utf8')
const EPHEMERAL_START = 32768
const ACTION = './.github/actions/reserve-test-ports'
const STACK_WORKFLOWS = ['ci-backend.yml', 'ci-e2e.yml', 'ci-database.yml'].map((name) => `.github/workflows/${name}`)

function reservedPorts() {
  const ports = new Set()
  for (const line of read('scripts/ci/reserved-ports.txt').split('\n')) {
    const entry = line.replace(/#.*/, '').trim()
    if (!entry) continue
    const [first, last = first] = entry.split('-').map(Number)
    for (let port = first; port <= last; port++) ports.add(port)
  }
  return ports
}

// The ports fresh-supabase.sh publishes: config.toml's 543NN with the prefix in front of the last two digits.
function publishedPorts(prefix) {
  const config = read('apps/backend/supabase/config.toml')
  return [...config.matchAll(/\b543(\d\d)\b/g)].map((match) => Number(prefix + match[1]))
}

function defaultPrefix() {
  const match = read('scripts/ci/fresh-supabase.sh').match(/FRESH_SUPABASE_PORT_PREFIX:-(\d+)/)
  assert.ok(match, 'fresh-supabase.sh no longer has a FRESH_SUPABASE_PORT_PREFIX default')
  return match[1]
}

test('the default stack ports are below the ephemeral range or reserved on the runner', () => {
  const reserved = reservedPorts()
  const ports = publishedPorts(defaultPrefix())
  assert.ok(ports.length > 0, 'config.toml publishes no 543NN ports; the pattern went stale')
  const exposed = ports.filter((port) => port >= EPHEMERAL_START && !reserved.has(port))
  assert.deepEqual(exposed, [], 'fixed Supabase ports inside the ephemeral range and not reserved')
})

test('every CI prefix that starts a stack is below the ephemeral range or reserved', () => {
  const reserved = reservedPorts()
  const prefixes = new Set([defaultPrefix()])
  for (const file of STACK_WORKFLOWS) {
    const match = read(file).match(/FRESH_SUPABASE_PORT_PREFIX: '(\d+)'/)
    if (match) prefixes.add(match[1])
  }
  for (const prefix of prefixes) {
    const exposed = publishedPorts(prefix).filter((port) => port >= EPHEMERAL_START && !reserved.has(port))
    assert.deepEqual(exposed, [], `prefix ${prefix} publishes ports inside the ephemeral range and not reserved`)
  }
})

test('every job that starts a Supabase stack reserves the ports before starting it', () => {
  for (const file of STACK_WORKFLOWS) {
    const yml = read(file)
    const reserve = yml.indexOf(`uses: ${ACTION}`)
    const start = yml.search(/fresh-supabase\.sh|migrations-check/)
    assert.ok(reserve !== -1, `${file} does not use ${ACTION}`)
    assert.ok(start !== -1, `${file} no longer starts a stack; remove it from STACK_WORKFLOWS`)
    assert.ok(reserve < start, `${file} starts the stack before reserving its ports`)
  }
})

test('the reserve action writes the list from reserved-ports.txt and merges it with the current value', () => {
  const action = read('.github/actions/reserve-test-ports/action.yml')
  assert.match(action, /scripts\/ci\/reserve-ports\.sh/)
  const script = read('scripts/ci/reserve-ports.sh')
  assert.match(script, /reserved-ports\.txt/)
  assert.match(script, /ip_local_reserved_ports/)
  assert.match(script, /sysctl -n net\.ipv4\.ip_local_reserved_ports/)
})
