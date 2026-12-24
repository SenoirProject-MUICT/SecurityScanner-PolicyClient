// `pnpm help:check`: says what is wrong with the help pages, by file and line. The build refuses the
// same things; this is the quick way to hear about them.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readHelpSite } from './site.mjs'

const dir = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../../docs/help', import.meta.url)))
const { pages, errors } = await readHelpSite(dir)

// GitHub shows each of these on its line in the pull request. The text comes from the page, so it is
// escaped: it must not be able to start a command of its own.
const escape = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const property = (text) => escape(text).replaceAll(':', '%3A').replaceAll(',', '%2C')

for (const { file, line, message } of errors) {
  console.log(`${file}:${line}\n  ${message}`)
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${property(file)},line=${line}::${escape(message)}`)
}

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`
if (errors.length) {
  const broken = new Set(errors.map((error) => error.file))
  const fine = pages.filter((page) => !broken.has(page.file)).length
  const rest = fine ? ` The other ${fine === 1 ? 'page is' : `${fine} pages are`} fine.` : ''
  console.log(`${count(errors.length, 'problem')} in ${count(broken.size, 'page')}.${rest}`)
  process.exitCode = 1
} else console.log(`${count(pages.length, 'help page')} ${pages.length === 1 ? 'is' : 'are'} fine.`)
