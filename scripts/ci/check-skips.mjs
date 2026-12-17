// Fails when a skipped Playwright test has no issue number. A skipped test is a decision someone must
// come back to, so it has to say where: a reason containing "#<issue>" (see "Skipping a flaky test"
// in CONTRIBUTING.md). No dependencies.
//
//   node scripts/ci/check-skips.mjs            check tests/e2e; exit 1 and list the offenders
//   node scripts/ci/check-skips.mjs --count    print only the number of skipped tests
//
// Counted: skipFlaky(...), test.describe.skip/fixme(...), test.skip/fixme() with no condition
// (no arguments, a title and a body, or `true`). Not counted: test.skip(<condition>, 'reason'), which
// only keeps a test off the project it does not apply to (for example mock-only specs on stack).
// Environment: GITHUB_STEP_SUMMARY (optional) gets a short summary.
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ISSUE = /#\d+/
const CALL = /(?<![\w$.])(?<!function\s)(?:test\.(?:describe\.)?(?:skip|fixme)|skipFlaky)\s*\(/g
// The helper itself and its own spec call skip functions with values that are not issue numbers.
const IGNORED = new Set(['tests/e2e/support/flaky.ts', 'tests/e2e/tooling/flaky.skip-helper.spec.ts'])
const QUOTES = new Set(['"', "'", '`'])

// The source with comments blanked (line numbers kept), so a "#12" or a call in a comment is ignored.
function withoutComments(source) {
  let out = ''
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (QUOTES.has(char)) {
      let j = i + 1
      while (j < source.length && source[j] !== char) j += source[j] === '\\' ? 2 : 1
      out += source.slice(i, j + 1)
      i = j
    } else if (char === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') out += (i++, ' ')
      i--
    } else if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end === -1 ? source.length : end + 2
      out += source.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop - 1
    } else out += char
  }
  return out
}

// The text between the parentheses of the call that opens at `open`, and its top-level arguments.
function readArguments(code, open) {
  const args = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < code.length; i++) {
    const char = code[i]
    if (QUOTES.has(char)) {
      i++
      while (i < code.length && code[i] !== char) i += code[i] === '\\' ? 2 : 1
    } else if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) {
      depth--
      if (depth === 0) { if (i > start) args.push(code.slice(start, i).trim()); return { args, text: code.slice(open + 1, i) } }
    } else if (char === ',' && depth === 1) { args.push(code.slice(start, i).trim()); start = i + 1 }
  }
  return { args, text: code.slice(open + 1) }
}

/** Every skipped test in `source`: { file, line, call, ok }. `ok` is true when its call names an issue. */
export function findSkips(source, file) {
  const code = withoutComments(source)
  const found = []
  for (const match of code.matchAll(CALL)) {
    const call = match[0].replace(/\s*\($/, '')
    const { args, text } = readArguments(code, match.index + match[0].length - 1)
    const first = args[0] ?? ''
    const unconditional = call === 'skipFlaky' || call.includes('describe') || args.length === 0 || first === 'true' || QUOTES.has(first[0])
    if (!unconditional) continue
    found.push({ file, line: code.slice(0, match.index).split('\n').length, call, ok: ISSUE.test(text) })
  }
  return found
}

function specFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? specFiles(full) : /\.(ts|tsx|mjs|js)$/.test(entry.name) ? [full] : []
  })
}

function main() {
  const rootIndex = process.argv.indexOf('--root')
  const root = rootIndex === -1 ? fileURLToPath(new URL('../..', import.meta.url)) : process.argv[rootIndex + 1]
  const skips = specFiles(path.join(root, 'tests/e2e')).sort().flatMap((file) => {
    const name = path.relative(root, file).split(path.sep).join('/')
    return IGNORED.has(name) ? [] : findSkips(readFileSync(file, 'utf8'), name)
  })
  const bad = skips.filter((skip) => !skip.ok)
  if (process.argv.includes('--count')) return console.log(skips.length)
  const summary = [`### Skipped tests: ${skips.length}`, '', bad.length ? `${bad.length} without an issue number:` : 'Every skipped test names its issue.',
    ...bad.map((skip) => `- \`${skip.file}:${skip.line}\` ${skip.call}`), '']
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`)
  console.log(`${skips.length} skipped test(s), ${bad.length} without an issue number.`)
  for (const skip of bad) console.error(`${skip.file}:${skip.line}: ${skip.call} needs "#<issue>" in its reason. Use skipFlaky(test, '#<issue>', '<reason>'); see CONTRIBUTING.md.`)
  if (bad.length) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
