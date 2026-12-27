// Runs when the app's Update button is used: `pnpm start` has stopped the API, jobs runner and web client, so run
// the updater and then the updated `pnpm start`. The first `pnpm start` stays as a small parent, so
// Ctrl+C keeps working however many updates follow. Keep this contract between versions: a supervised
// start exits with 75 to ask for another update, and calls finishRestart() once it is ready.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { root } from './lib.mjs'
import { readStatus, takeRequest, writeStatus } from './update-state.mjs'

const AGAIN = 75
const ROLLBACK_FAILED = 2

export async function handOver({ apiPort, appOrigin }) {
  // Exits explicitly: the parent is waiting, and holds the loop.
  if (process.env.POLICYDESK_SUPERVISED) process.exit(AGAIN)

  let child
  let interrupted = false
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      interrupted = true
      // Ctrl+C already reaches the whole process group; the other signals must be passed on.
      if (signal !== 'SIGINT') child?.kill(signal)
    })
  }
  const run = (script, args, env = {}) => new Promise((resolve) => {
    child = spawn(process.execPath, [path.join(root, 'scripts', script), ...args], { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
    child.on('error', (error) => { console.error(error.message); resolve(1) })
    child.on('close', (code) => resolve(code ?? 1))
  })
  const serving = ['--supervised', '--api-port', apiPort, '--app-origin', appOrigin]
  const startAgain = () => run('start.mjs', process.argv.slice(2), { POLICYDESK_SUPERVISED: '1' })

  let code = AGAIN
  while (code === AGAIN && !interrupted) {
    const request = takeRequest()
    if (!request) break
    const updated = await run('update.mjs', [...serving, '--version', request.version], { POLICYDESK_UPDATE_TOKEN: request.token })
    if (interrupted) break
    if (updated === ROLLBACK_FAILED) process.exit(1)
    code = await startAgain()
    const status = readStatus()
    if (interrupted || code === AGAIN || status?.state !== 'restarting') continue
    // The app stopped before it was ready.
    if (status.rolledBack) {
      writeStatus({ ...status, state: 'rollback-failed', message: `${status.message} The previous version did not start either. See the terminal.` })
      break
    }
    if (await run('update.mjs', [...serving, '--rollback'], { POLICYDESK_UPDATE_TOKEN: status.token }) === ROLLBACK_FAILED) process.exit(1)
    if (!interrupted) code = await startAgain()
  }
  process.exit(code === AGAIN ? 0 : code)
}
