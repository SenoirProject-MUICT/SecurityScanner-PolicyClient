// `pnpm reset-platform-owner`: remove the Platform owner and print a new setup code.
// For a lost owner account. It needs this server (the service-role key in apps/backend/.env);
// workspaces and their data are not changed. Pass --yes to skip the question.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { backend, venvPython } from './lib.mjs'

const yes = process.argv.includes('--yes') ? ['--yes'] : []
const result = spawnSync(venvPython, ['-m', 'policydesk_api.platform_cli', 'reset-owner', ...yes], {
  cwd: backend, env: { ...process.env, PYTHONPATH: path.join(backend, 'src') }, stdio: 'inherit',
})
process.exit(result.status ?? 1)
