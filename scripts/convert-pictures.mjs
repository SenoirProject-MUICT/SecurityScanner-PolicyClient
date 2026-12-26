// `pnpm convert-pictures`: converts the pictures uploaded before uploads were converted.
// Without an option it only lists what it would do; --convert and --delete-originals change things.
// It needs this server (the service-role key in apps/backend/.env). See docs/operating.md.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { backend, venvPython } from './lib.mjs'

const options = process.argv.slice(2).filter((option) => option !== '--')
const result = spawnSync(venvPython, ['-m', 'policydesk_api.pictures_cli', ...options], {
  cwd: backend, env: { ...process.env, PYTHONPATH: path.join(backend, 'src') }, stdio: 'inherit',
})
process.exit(result.status ?? 1)
