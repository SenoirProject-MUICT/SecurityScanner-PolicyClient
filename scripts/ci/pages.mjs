// Shared by the scripts that write reports to the gh-pages branch.
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const BRANCH = 'gh-pages'
export const repository = process.env.GITHUB_REPOSITORY

export const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024, ...options }).trim()
export const gh = (...args) => run('gh', args)

export function siteUrl() {
  const [owner, name] = repository.split('/')
  return `https://${owner.toLowerCase()}.github.io/${name}/`
}

/** A fresh clone of gh-pages, or an empty repository on that branch if it does not exist yet. */
export function openBranch(cloneArgs = []) {
  gh('auth', 'setup-git')
  const dir = mkdtempSync(path.join(tmpdir(), 'pages-'))
  const url = `https://github.com/${repository}.git`
  const git = (...args) => run('git', ['-C', dir, ...args])
  const exists = Boolean(run('git', ['ls-remote', '--heads', url, BRANCH]))
  if (exists) run('git', ['clone', '--quiet', '--depth', '1', '--single-branch', '--branch', BRANCH, ...cloneArgs, url, dir])
  else {
    run('git', ['init', '--quiet', '--initial-branch', BRANCH, dir])
    git('remote', 'add', 'origin', url)
  }
  git('config', 'user.name', 'github-actions[bot]')
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
  return { dir, git, exists }
}
