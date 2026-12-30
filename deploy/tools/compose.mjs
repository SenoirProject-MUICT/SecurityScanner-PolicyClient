import { channel } from 'node:diagnostics_channel'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { complete, parseAddress, readSecrets, readSettings, writeImages } from './config.mjs'
import { checkFiles, fail } from './release.mjs'
import { writeAtomic } from './state.mjs'
import { cleanEnv, isVerified } from './verify.mjs'
import { layout as defaultLayout } from './layout.mjs'

function windowsVolumeOverride(releaseDir, project) {
  const file = path.join(releaseDir, 'compose.windows.local.yml')
  // Docker tracks named volume references, including while API and jobs are stopped.
  // Mount only the update directory into app containers. The installer keys and backups stay private.
  writeAtomic(file, `services:
  api:
    volumes:
      - &update
        type: volume
        source: installer
        target: /var/lib/zentra/update
        bind: !reset null
        volume: {nocopy: true, subpath: state/update}
  jobs:
    volumes:
      - <<: *update
        read_only: true
volumes:
  installer:
    external: true
    name: ${project}_installer
`)
  return file
}

const END_LINKS_SQL = `do $$
declare
  v_job uuid;
begin
  if to_regclass('public.email_outbox') is not null then
    for v_job in
      select id from public.email_outbox
      where state in ('queued', 'sending')
        and purpose in ('invite', 'password_reset', 'email_confirmation', 'registration')
      for update
    loop
      perform public.close_email(v_job, 'cancelled', 'address_changed');
    end loop;
  end if;
  if to_regclass('public.workspace_email_invites') is not null then
    update public.workspace_email_invites
    set cancelled_at = now()
    where cancelled_at is null and consumed_at is null;
  end if;
  if to_regclass('zentra_proofs.accounts') is not null then
    delete from zentra_proofs.accounts
    where purpose in ('email_confirmation', 'password_reset')
      and verified_at is null;
  end if;
  if to_regclass('zentra_joins.email_proofs') is not null then
    delete from zentra_joins.email_proofs
    where consumed_at is null;
  end if;
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions;
  end if;
end $$;`

const OWNER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const END_OWNER_LINKS_SQL = `begin;
select set_config('zentra.reset_owner_id', :'owner_id', true);
do $$
declare
  v_owner uuid := current_setting('zentra.reset_owner_id')::uuid;
  v_email text;
  v_job uuid;
begin
  if not exists (select 1 from auth.users where id = v_owner) then
    raise exception 'unknown_owner';
  end if;
  select lower(btrim(email)) into v_email from auth.users where id = v_owner;
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions where user_id = v_owner;
  end if;
  if to_regclass('zentra_proofs.accounts') is not null then
    for v_job in
      delete from zentra_proofs.accounts
      where (user_id = v_owner and purpose = 'password_reset')
        or (user_id = v_owner and purpose = 'email_confirmation' and verified_at is null)
        or (purpose = 'password_reset' and issuer = v_owner)
      returning job_id
    loop
      if v_job is not null and to_regclass('public.email_outbox') is not null then
        perform public.close_email(v_job, 'cancelled', 'configuration_changed');
      end if;
    end loop;
  end if;
  if to_regclass('zentra_proofs.resets') is not null then
    delete from zentra_proofs.resets where user_id = v_owner;
  end if;
  if to_regclass('zentra_joins.email_proofs') is not null and v_email is not null then
    for v_job in
      delete from zentra_joins.email_proofs
      where consumed_at is null and lower(btrim(email)) = v_email
      returning job_id
    loop
      if v_job is not null and to_regclass('public.email_outbox') is not null then
        perform public.close_email(v_job, 'cancelled', 'configuration_changed');
      end if;
    end loop;
  end if;
  if to_regclass('public.workspace_email_invites') is not null then
    for v_job in
      update public.workspace_email_invites
      set cancelled_at = now()
      where cancelled_at is null and consumed_at is null
        and (creator = v_owner or (v_email is not null and lower(btrim(email)) = v_email))
      returning job_id
    loop
      if v_job is not null and to_regclass('public.email_outbox') is not null then
        perform public.close_email(v_job, 'cancelled', 'configuration_changed');
      end if;
    end loop;
  end if;
  if to_regclass('public.email_outbox') is not null then
    for v_job in
      select id from public.email_outbox
      where state in ('queued', 'sending')
        and purpose in ('invite', 'password_reset', 'email_confirmation', 'registration')
        and requested_by = v_owner
      for update
    loop
      perform public.close_email(v_job, 'cancelled', 'configuration_changed');
    end loop;
  end if;
end $$;
commit;
`

const cliActions = new Set(['resetOwnerPassword', 'resetPassword', 'convertPictures', 'mailRelay'])

const start = ['up', '--quiet-pull', '--detach', '--wait', '--wait-timeout', '600', '--no-build']
const actions = {
  private: [...start, 'api'],
  mark: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c',
    "insert into public.feature_flags (key, enabled) values ('openRegistration', false) on conflict (key) do update set enabled = false"],
  endLinks: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c', END_LINKS_SQL],
  readOwner: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c',
    'select owner_id from public.platform_setup where singleton'],
  endOwnerLinks: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'],
  code: ['exec', '-T', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'setup-code'],
  resetOwnerPassword: ['exec', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'reset-owner-password'],
  resetPassword: ['exec', '-T', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'reset-password'],
  convertPictures: ['exec', 'api', 'python', '-m', 'policydesk_api.pictures_cli'],
  mailRelay: ['exec', 'api', 'python', '-m', 'policydesk_api.platform_cli', 'mail-relay'],
  check: ['config', '--quiet'],
  pull: ['pull', '--policy', 'missing'],
  up: ['up', '--detach', '--wait', '--wait-timeout', '600', '--no-build', '--remove-orphans'],
  restartWeb: ['up', '--quiet-pull', '--detach', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', '--no-build', 'web'],
  restartApi: ['up', '--quiet-pull', '--detach', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '180', '--no-build', 'api'],
  restartJobs: ['up', '--quiet-pull', '--detach', '--no-deps', '--force-recreate', '--no-build', 'jobs'],
  stopJobs: ['stop', '-t', '60', 'jobs'],
  startJobs: ['up', '--quiet-pull', '--detach', '--no-deps', '--no-build', 'jobs'],
  stopApp: ['stop', '-t', '60', 'web', 'api', 'jobs'],
  startCore: ['up', '--quiet-pull', '--detach', '--wait', '--wait-timeout', '300', '--no-build', 'db', 'auth', 'storage', 'rest', 'router'],
  migrate: ['up', '--quiet-pull', '--no-build', '--force-recreate', '--exit-code-from', 'migrate', 'migrate'],
  checkReady: ['exec', '-T', 'api', 'python', '-c', "import urllib.request as r, json; d=json.loads(r.urlopen('http://127.0.0.1:8000/api/v1/health/ready', timeout=5).read()); assert d.get('status')=='ok'"],
  readVersion: ['exec', '-T', 'api', 'python', '-c', 'from policydesk_api.core.version import APP_VERSION; print(APP_VERSION)'],
  readMigrations: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c',
    'select version from supabase_migrations.schema_migrations order by version'],
  checkAuth: ['exec', '-T', 'auth', 'wget', '-q', '-O', '/dev/null', 'http://127.0.0.1:9999/health'],
  readOpenRegistration: ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c',
    "select enabled from public.feature_flags where key = 'openRegistration'"],
  syncRepositories: ['exec', '-T', 'api', 'python', '-m', 'policydesk_api.jobs.reconcile_repositories'],
  stop: ['stop'],
  down: ['down'],
  status: ['ps', '--all'],
  logs: ['logs', '--no-color', '--tail', '100'],
}
// Compose service names, and what the person installing calls them.
const names = {
  db: 'database', auth: 'sign-in service', storage: 'file service', rest: 'data service',
  router: 'internal router', migrate: 'database update', api: 'app server', jobs: 'background jobs', web: 'web server',
}
const services = Object.keys(names)

const hints = {
  check: 'Check the server settings and release files.',
  pull: 'Check the network, registry access and free disk space.',
  up: 'Check the service logs and whether the ports are free.',
}

function composeFailure(action, { error, status, signal, stderr }) {
  if (action === 'private') {
    const service = /zentra-([a-z]+)-[0-9]+ (?:is unhealthy|exited|Error|failed)/i.exec(stderr)?.[1]
    fail('compose-failed', services.includes(service)
      ? `Zentra could not start the ${names[service]}. To see its log, run: sudo docker logs --tail 50 zentra-${service}-1`
      : 'Zentra could not start the server. To find the part that failed, run: sudo docker ps -a')
  }
  if (error?.code === 'ENOENT') fail('compose-failed', 'Docker was not found in the tools image.')
  if (error?.code === 'ENOBUFS') fail('compose-failed', 'Compose output exceeded the 8 MiB limit. Select one service.')
  const reason = Number.isInteger(status) ? 'exit code ' + status : signal ? 'interrupted' : 'could not start'
  const hint = hints[action] ?? 'Check that Docker is running and its socket is accessible.'
  throw Object.assign(new Error(`Compose ${action} failed (${reason}). ${hint}`), {
    code: 'compose-failed',
    ...(Number.isInteger(status) ? { exitStatus: status } : {}),
  })
}

function directory(value) {
  return typeof value === 'string' && /^\/[a-zA-Z0-9_./-]+$/.test(value)
    && path.resolve(value) === value
}

export function runCompose({
  etcDir, releaseDir, release, action, service, candidateSni, ownerId, cliArgs = [], interactive = false,
  run = spawnSync, layout = defaultLayout,
}) {
  if (!directory(etcDir) || !directory(releaseDir) || typeof action !== 'string' || !Object.hasOwn(actions, action)
    || (service !== undefined && (action !== 'logs' || !services.includes(service)))) fail('bad-command')
  const isCli = cliActions.has(action)
  if (!isCli && (cliArgs.length > 0 || interactive)) fail('bad-command')
  if (ownerId !== undefined) {
    if (action !== 'endOwnerLinks' || typeof ownerId !== 'string' || !OWNER_UUID.test(ownerId)) fail('bad-command')
  } else if (action === 'endOwnerLinks') {
    fail('bad-command')
  }
  if (!Array.isArray(cliArgs) || cliArgs.some(arg => typeof arg !== 'string' || arg.includes('\0'))) fail('bad-command')
  if (candidateSni !== undefined) {
    if (action !== 'restartWeb') fail('bad-command')
    let parsed
    try { parsed = parseAddress(candidateSni) } catch { fail('bad-command') }
    if (!parsed.isIp) fail('bad-command')
  }
  const settings = readSettings(etcDir)
  const secrets = readSecrets(etcDir)
  if (!settings || !complete(secrets)) fail('not-set-up')
  if (!isVerified(release)) fail('signature')
  checkFiles(releaseDir, release)
  writeImages(releaseDir, release)
  // The proxy overlay publishes only on 127.0.0.1, which is also what a local install wants.
  const overlay = settings.ZENTRA_CONNECTION === 'proxy' || settings.ZENTRA_LOCAL_PORT ? 'compose.proxy.yml' : 'compose.ports.yml'
  const actionArgs = [...actions[action]]
  if (action === 'endOwnerLinks') actionArgs.push('-v', 'owner_id=' + ownerId.toLowerCase())
  if (isCli && !interactive && actionArgs[1] !== '-T') actionArgs.splice(1, 0, '-T')
  const args = ['compose', '--project-name', layout.project, '--project-directory', releaseDir,
    '--env-file', path.join(etcDir, 'settings.env'), '--env-file', path.join(etcDir, 'secrets.env'),
    '--env-file', path.join(releaseDir, 'images.env'), '--file', path.join(releaseDir, 'compose.yml'),
    '--file', path.join(releaseDir, overlay)]
  if (layout.platform === 'windows') args.push('--file', windowsVolumeOverride(releaseDir, layout.project))
  args.push(...actionArgs, ...cliArgs)
  if (service) args.push(service)
  // Pull and startup output is streamed so download progress and Docker errors stay visible.
  const capture = ['logs', 'status', 'code', 'readOwner', 'readVersion', 'readMigrations', 'readOpenRegistration'].includes(action)
  const stdio = action === 'pull' || action === 'up'
    ? 'inherit'
    : isCli && interactive
    ? 'inherit'
    : isCli
      ? ['inherit', 'pipe', 'pipe']
      : [action === 'endOwnerLinks' ? 'pipe' : 'ignore', capture || action === 'private' ? 'pipe' : 'ignore', action === 'private' ? 'pipe' : 'ignore']
  const result = run('docker', args, {
    env: {
      ...cleanEnv,
      DOCKER_HOST: 'unix:///var/run/docker.sock',
      // Docker reads these folders on the computer itself, so they must match the mounted paths.
      ...(layout.local ? {
        ZENTRA_UPDATE_DIR: layout.update, ZENTRA_CERT_DIR: layout.certs,
        ...(settings.ZENTRA_LOCAL_PORT ? { ZENTRA_PROXY_PORT: settings.ZENTRA_LOCAL_PORT } : {}),
      } : {}),
      ...(candidateSni ? { ZENTRA_DEFAULT_SNI: candidateSni } : {}),
    },
    ...(action === 'endOwnerLinks' ? { input: END_OWNER_LINKS_SQL } : {}),
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio,
  })
  function redact(output) {
    if (!output) return ''
    for (const secret of Object.values(secrets)) output = output.replaceAll(secret, '[secret]')
    return output
  }
  if (isCli && !interactive) {
    if (result.stdout) process.stdout.write(redact(result.stdout))
    if (result.stderr) process.stderr.write(redact(result.stderr))
  }
  if (action === 'private') {
    const diagnostics = channel('zentra.compose')
    if (diagnostics.hasSubscribers) diagnostics.publish(redact([result.stdout, result.stderr].join('\n')).slice(-3000))
  }
  if (result.status !== 0 || result.error) composeFailure(action, result)
  return capture ? redact(result.stdout) : ''
}
