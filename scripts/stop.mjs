// `pnpm stop`: stop the local Supabase containers. Data is kept unless --delete-data is given.
// The API and web client are stopped with Ctrl+C in the terminal running `pnpm start`.
import { parseArgs } from 'node:util'
import { checkDocker, fail, runSupabase } from './lib.mjs'

const { values: options } = parseArgs({ options: { 'delete-data': { type: 'boolean' }, help: { type: 'boolean' } } })
if (options.help) {
  console.log('Usage: pnpm stop [--delete-data]\n\n  --delete-data   Also erase the local database: accounts, workspaces and policies. Cannot be undone.')
  process.exit(0)
}

checkDocker()
const result = await runSupabase(['stop', ...(options['delete-data'] ? ['--no-backup'] : [])], { progress: 'still stopping' })
if (!result.ok) fail(`Local Supabase did not stop:\n${result.output}`)
console.log(options['delete-data']
  ? 'Local Supabase stopped and its data deleted. "pnpm start" begins with an empty database.'
  : 'Local Supabase stopped. Your data is kept for the next "pnpm start".')
