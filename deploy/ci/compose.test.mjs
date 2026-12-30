import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import { pinnedImages } from './images.mjs'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const load = path => parse(read(path), { merge: true })
const compose = load('deploy/compose.yml')
const services = Object.entries(compose.services)
const own = ['web', 'api', 'jobs', 'migrate']
const env = name => compose.services[name].environment
const needs = name => Object.fromEntries(
  Object.entries(compose.services[name].depends_on ?? {}).map(([key, value]) => [key, value.condition]))

test('copied images are pinned by version and digest, our own are built from this repository', () => {
  for (const [name, service] of services) {
    if (own.includes(name)) {
      assert.match(service.image, /^\$\{ZENTRA_\w+_IMAGE:-zentra-\w+:dev\}$/, name)
      if (name !== 'jobs') assert.equal(service.build.context, '..', name)
    } else {
      assert.match(service.image, /:[\w.-]+@sha256:[a-f0-9]{64}$/, name)
    }
  }
  assert.equal(compose.services.jobs.image, compose.services.api.image, 'jobs run the API image')
})

test('every password, key and secret is required from outside, with no default', () => {
  for (const [name, service] of services) {
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      if (!/(PASSWORD|SECRET|_KEY|DATABASE_URL|DB_URI)$/.test(key)) continue
      if (key.startsWith('GOTRUE_SECURITY_')) continue
      assert.match(value, /\$\{\w+:\?required\}/, `${name}.${key}`)
      assert.doesNotMatch(value, /\$\{\w+:-/, `${name}.${key}`)
    }
  }
})

test('only the web container has a way in from outside', () => {
  for (const [name, service] of services) {
    assert.equal(service.ports, undefined, `${name} publishes a port in the base file`)
    assert.equal(service.network_mode, undefined, name)
  }
  for (const [file, ports] of [
    ['deploy/compose.ports.yml', [/:8080$/, /:8443$/]],
    ['deploy/compose.proxy.yml', [/^127\.0\.0\.1:\$\{ZENTRA_PROXY_PORT:-\d+\}:8080$/]],
  ]) {
    const override = load(file)
    assert.deepEqual(Object.keys(override.services), ['web'], file)
    assert.equal(override.services.web.ports.length, ports.length, file)
    ports.forEach((port, index) => assert.match(override.services.web.ports[index], port, file))
  }
  const internal = Object.entries(compose.networks).filter(([, value]) => value?.internal).map(([key]) => key)
  const networks = name => [compose.services[name].networks ?? 'default'].flat()
    .flatMap(value => typeof value === 'string' ? [value] : Object.keys(value))
  for (const name of ['db', 'auth', 'rest', 'storage', 'router', 'migrate']) {
    for (const network of networks(name)) assert.ok(internal.includes(network), `${name} is on ${network}`)
  }
  for (const name of ['db', 'auth', 'rest', 'router']) {
    for (const network of networks(name)) assert.ok(!networks('web').includes(network), `web reaches ${name}`)
  }
})

test('every service has limits, short logs and no new privileges', () => {
  for (const [name, service] of services) {
    assert.ok(service.mem_limit, `${name} memory`)
    assert.ok(service.pids_limit, `${name} processes`)
    assert.equal(service.logging?.options?.['max-size'], '10m', name)
    assert.deepEqual(service.security_opt, ['no-new-privileges:true'], name)
    if (name !== 'migrate') assert.equal(service.restart, 'unless-stopped', name)
    if (!['migrate', 'jobs'].includes(name)) assert.ok(service.healthcheck, `${name} health check`)
  }
  for (const name of [...own, 'router']) {
    assert.equal(compose.services[name].read_only, true, `${name} read only`)
    assert.deepEqual(compose.services[name].cap_drop, ['ALL'], `${name} capabilities`)
  }
})

test('the database starts first, then Auth and Storage, then the migrations, then the rest', () => {
  assert.equal(needs('auth').db, 'service_healthy')
  assert.equal(needs('storage').db, 'service_healthy')
  assert.equal(needs('migrate').auth, 'service_healthy')
  assert.equal(needs('migrate').storage, 'service_healthy')
  assert.ok(needs('migrate').rest, 'REST must be up to be told about new tables')
  assert.equal(needs('api').migrate, 'service_completed_successfully')
  assert.equal(needs('jobs').migrate, 'service_completed_successfully')
  assert.equal(needs('web').api, 'service_healthy')
})

test('REST returns as many rows as the CLI does, which the API paging relies on', () => {
  assert.doesNotMatch(read('apps/backend/supabase/config.toml'), /max_rows/)
  assert.equal(env('rest').PGRST_DB_MAX_ROWS, '1000')
})

test('the API and jobs get the server settings and share the update folder', () => {
  for (const name of ['api', 'jobs']) {
    const settings = env(name)
    assert.equal(settings.POLICYDESK_INSTALL_KIND, 'server')
    assert.equal(settings.POLICYDESK_CONNECTION, '${ZENTRA_CONNECTION:?required}')
    assert.equal(settings.POLICYDESK_DESKTOP_PORT, '${ZENTRA_LOCAL_PORT:-}')
    assert.equal(settings.POLICYDESK_APP_BASE_URL, '${SITE_URL:?required}')
    assert.equal(settings.POLICYDESK_API_BASE_URL, '${SITE_URL:?required}')
    assert.equal(settings.POLICYDESK_SUPABASE_PUBLIC_URL, '${SITE_URL:?required}')
    assert.equal(settings.POLICYDESK_SUPABASE_URL, 'http://router:8000')
    assert.equal(settings.POLICYDESK_TRUSTED_WEB_SERVER, compose.services.web.networks.app.ipv4_address)
    assert.equal(settings.POLICYDESK_UPDATE_DIR, '/var/lib/zentra/update')
    for (const key of ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'JOIN_CODE_ENCRYPTION_KEY', 'EMAIL_ENCRYPTION_KEY']) {
      assert.match(settings['POLICYDESK_' + key], /:\?required/, `${name} ${key}`)
    }
    const update = compose.services[name].volumes.find(volume => volume.target === '/var/lib/zentra/update')
    assert.equal(update.type, 'bind')
    assert.equal(update.bind.create_host_path, false)
    assert.equal(Boolean(update.read_only), name === 'jobs')
  }
})

test('our database access rules allow a backup copy from inside the database container only', () => {
  const rules = read('deploy/database/pg_hba.conf').split('\n')
    .map(line => line.trim().split(/\s+/).join(' ')).filter(line => line && !line.startsWith('#'))
  assert.deepEqual(rules.filter(line => / replication /.test(line)), ['local replication postgres peer'])
  assert.ok(!rules.some(line => /^host .*(0\.0\.0\.0|::0).* trust/.test(line)))
  assert.ok(compose.services.db.volumes.some(volume => volume === './database/pg_hba.conf:/etc/postgresql/pg_hba.conf:ro'))
})

test('image bases are pinned and match the versions the tests use', () => {
  for (const name of ['web', 'api', 'migrate']) {
    const bases = [...read(`deploy/${name}/Dockerfile`).matchAll(/^FROM (\S+)/gm)].map(match => match[1])
    assert.ok(bases.length, name)
    for (const base of bases) assert.match(base, /:[\w.-]+@sha256:[a-f0-9]{64}$/, `${name}: ${base}`)
  }
  assert.match(read('deploy/web/Dockerfile'), new RegExp(`node:${read('.nvmrc').trim().replaceAll('.', '\\.')}-`))
  const cli = JSON.parse(read('apps/backend/package.json')).devDependencies.supabase
  const migrate = read('deploy/migrate/Dockerfile')
  assert.match(migrate, new RegExp(`ARG CLI_VERSION=${cli.replaceAll('.', '\\.')}\\n`))
  assert.equal(migrate.match(/[a-f0-9]{64}(?= |$)/gm)?.length >= 2, true, 'a checksum for each processor type')
  const caddy = /caddy:2[\w.-]+@sha256:[a-f0-9]{64}/
  assert.equal(read('deploy/web/Dockerfile').match(caddy)[0], compose.services.router.image.split('/').at(-1))
})

// AWS's public copy of the official images limits how much a shared address may pull without an account.
test('official base images come from Docker Hub, where CI can sign in', () => {
  const bases = ['web', 'api', 'migrate'].flatMap(name =>
    [...read(`deploy/${name}/Dockerfile`).matchAll(/^FROM (\S+)/gm)].map(match => match[1]))
  for (const image of [...bases, compose.services.router.image]) assert.match(image, /^docker\.io\/library\//)
})

// jobs runs the API image without building it, so "pull what cannot be built" would ask a registry for it.
test('the stack check pulls exactly the copied images, by their pinned reference', () => {
  const stack = read('deploy/ci/stack.sh')
  assert.match(stack, /for ref in "\$\{images\[@\]\}"; do\n\s*retry_pull docker pull --quiet "\$ref"/)
  assert.doesNotMatch(stack, /docker compose .* pull /, 'no service pulls by name')
  const copied = services.filter(([, service]) => !service.image.startsWith('${ZENTRA_')).map(([name]) => name)
  assert.deepEqual(pinnedImages(read('deploy/compose.yml')).map((image) => image.service).toSorted(), copied.toSorted())
})

// API and Storage start before web and would otherwise be handed its fixed address.
test('automatic addresses on the app network never include the web server\'s', () => {
  const fallback = value => value.match(/:-([^}]+)\}/)[1]
  const number = address => address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0)
  const [pool] = compose.networks.app.ipam.config
  assert.ok(pool.ip_range, 'no range for automatic addresses')
  const [start, bits] = fallback(pool.ip_range).split('/')
  const web = number(fallback(compose.services.web.networks.app.ipv4_address))
  assert.ok(web < number(start) || web >= number(start) + 2 ** (32 - bits))
})

// The messages CI has really seen from the two registries.
test('a registry limit is retried, any other pull failure is not', () => {
  const limit = new RegExp(read('deploy/ci/stack.sh').match(/grep -qiE '([^']+)' "\$tmp\/pull\.log"/)[1], 'i')
  assert.match('toomanyrequests: Data limit exceeded', limit)
  assert.match('Error response from daemon: error from registry: Data limit exceeded', limit)
  assert.match('toomanyrequests: Rate exceeded', limit)
  assert.doesNotMatch('pull access denied for zentra-api, repository does not exist', limit)
})

// GitHub's runner keeps port 443 of one loopback address for itself, so CI binds 127.0.0.1 only.
test('the direct ports listen everywhere unless one address is chosen', () => {
  for (const port of load('deploy/compose.ports.yml').services.web.ports) {
    assert.match(port, /^\$\{ZENTRA_BIND_ADDRESS:-0\.0\.0\.0\}:/)
  }
  assert.match(read('deploy/ci/stack.sh'), /ZENTRA_BIND_ADDRESS=127\.0\.0\.1/)
})

// The web image builds Help from docs/help and docs/help-th: both must pass Docker's allow list and be copied.
test('the web image gets both English and Thai help pages to build from', () => {
  const ignore = read('.dockerignore').split('\n').map((line) => line.trim())
  const dockerfile = read('deploy/web/Dockerfile')
  for (const dir of ['docs/help', 'docs/help-th']) {
    assert.ok(ignore.includes(`!${dir}`), `.dockerignore must allow ${dir}`)
    assert.match(dockerfile, new RegExp(`^COPY ${dir} ${dir}\\s*$`, 'm'), `deploy/web/Dockerfile must copy ${dir}`)
  }
})
