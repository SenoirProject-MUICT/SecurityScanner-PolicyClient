// `pnpm help:check`: says what is wrong with the help pages, by file and line. The build refuses the
// same things; this is the quick way to hear about them. Without a folder it checks the English pages
// (docs/help) and the Thai ones (docs/help-th), where English pages are the fallback for missing Thai ones.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readHelpSite } from './site.mjs'

const repo = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
const dir = process.argv[2]

async function readSites() {
  if (dir) return [await readHelpSite(path.resolve(dir))]
  const english = await readHelpSite(path.join(repo, 'docs/help'), repo)
  const thai = await readHelpSite(path.join(repo, 'docs/help-th'), repo, { fallback: english.index })
  return [english, thai]
}

const sites = await readSites()
const pages = sites.flatMap((site) => site.pages)
const errors = sites.flatMap((site) => site.errors)

// GitHub shows each of these on its line in the pull request. The text comes from the page, so it is
// escaped: it must not be able to start a command of its own.
const escape = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
const property = (text) => escape(text).replaceAll(':', '%3A').replaceAll(',', '%2C')

for (const { file, line, message } of errors) {
  console.log(`${file}:${line}\n  ${message}`)
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${property(file)},line=${line}::${escape(message)}`)
}

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`
const fine = (site, index) => {
  const page = index === 1 ? 'Thai help page' : 'help page'
  return `${count(site.pages.length, page)} ${site.pages.length === 1 ? 'is' : 'are'} fine.`
}
if (errors.length) {
  const broken = new Set(errors.map((error) => error.file))
  const rest = pages.filter((page) => !broken.has(page.file)).length
  const other = rest ? ` The other ${rest === 1 ? 'page is' : `${rest} pages are`} fine.` : ''
  console.log(`${count(errors.length, 'problem')} in ${count(broken.size, 'page')}.${other}`)
  process.exitCode = 1
} else console.log(sites.map(fine).join(' '))
