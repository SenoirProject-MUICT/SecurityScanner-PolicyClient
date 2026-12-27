import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test as setup } from '@playwright/test'
import { readStack, root } from './env'
import { installed } from './releases'
import { ownerMarker, runVerifyScript } from './verify-scripts'

setup('start the verify stack', async () => {
  setup.setTimeout(10 * 60_000)
  const running = readStack()
  if (running) {
    // down.sh and the tests write to this database, so never borrow the developer's own.
    if (running.VERIFY_DB_CONTAINER === 'supabase_db_policies-client' && !process.env.E2E_ALLOW_DEFAULT_DB) {
      throw new Error('The running verify stack uses the "policies-client" database. Run down.sh first, or set E2E_ALLOW_DEFAULT_DB=1.')
    }
    runVerifyScript('doctor.sh')
    return
  }
  const workdir = process.env.VERIFY_SUPABASE_WORKDIR ?? createDisposableSupabase()
  mkdirSync(path.dirname(ownerMarker), { recursive: true })
  writeFileSync(ownerMarker, workdir)
  // A production build loads far faster than the dev server's on-demand modules.
  runVerifyScript('up.sh', {
    VERIFY_SUPABASE_WORKDIR: workdir,
    VERIFY_WEB_SERVER: process.env.E2E_DEV_SERVER ? 'dev' : 'preview',
    POLICYDESK_APP_VERSION: installed,
  })
})

/** A throwaway Supabase project for this checkout, so the default "policies-client" is never touched. */
function createDisposableSupabase() {
  const workdir = path.join(root, '.verify/e2e-supabase')
  const source = path.join(root, 'apps/backend/supabase')
  rmSync(workdir, { recursive: true, force: true })
  cpSync(path.join(source, 'migrations'), path.join(workdir, 'supabase/migrations'), { recursive: true })
  const projectId = `pd-e2e-${createHash('sha1').update(root).digest('hex').slice(0, 6)}`
  const portPrefix = process.env.E2E_SUPABASE_PORT_PREFIX ?? '583'
  const config = readFileSync(path.join(source, 'config.toml'), 'utf8')
    .replace('"policies-client"', `"${projectId}"`)
    .replace(/543(\d\d)/g, `${portPrefix}$1`)
  // Realtime is unused; storage is not — the app stores avatars and banners in it.
  writeFileSync(path.join(workdir, 'supabase/config.toml'), `${config}\n[realtime]\nenabled = false\n`)
  execFileSync('grep', ['-q', projectId, path.join(workdir, 'supabase/config.toml')])
  return workdir
}
