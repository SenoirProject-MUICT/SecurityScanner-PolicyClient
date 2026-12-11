// Which labels a pull request should carry, from what Nx says its changes affect. Prints a JSON
// list. Needs NX_BASE and NX_HEAD. This runs the pull request's own Nx configuration, so it only
// ever runs without write permission; apply-labels.mjs does the writing.
import { execFileSync } from 'node:child_process'

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim()

// Shared files make every project "affected" so that everything is tested. For labels they would
// only be noise: a workflow-only change is a CI change, not a backend and client change.
const SHARED = /^(\.github\/|scripts\/ci\/|(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json|\.nxignore|\.nvmrc|\.python-version)$)/
const CI_FILES = /^(\.github\/(workflows|actions)\/|scripts\/ci\/|(nx\.json|\.nxignore)$|\.github\/dependabot\.yml$)/
// Test code itself. The e2e projects are also "affected" by application changes, which is not this.
const TEST_FILES = /^(tests\/(?!e2e-stack\/project\.json$|e2e\/project\.json$)|apps\/backend\/tests\/|playwright(\.visual|\.merge)?\.config\.ts$|\.claude\/skills\/verify\/(scripts|harness)\/)/
const DOCS = /\.md$|^docs\//

const files = run('git', ['diff', '--name-only', '--no-renames', process.env.NX_BASE, process.env.NX_HEAD]).split('\n').filter(Boolean)
const own = files.filter((file) => !SHARED.test(file))
const affected = own.length ? JSON.parse(run('pnpm', ['-s', 'nx', 'show', 'projects', '--affected', '--json', `--files=${own.join(',')}`])) : []

const labels = []
if (affected.includes('backend')) labels.push('Backend changes')
if (affected.includes('client')) labels.push('Client changes')
if (affected.includes('backend') && affected.includes('client')) labels.push('Full stack')
if (affected.includes('database')) labels.push('Database changes')
if (files.some((file) => TEST_FILES.test(file) && !DOCS.test(file))) labels.push('Test changes')
if (files.some((file) => CI_FILES.test(file))) labels.push('CI changes')
if (files.length && files.every((file) => DOCS.test(file))) labels.push('Documentation')
console.log(JSON.stringify(labels))
