// `node scripts/release-notes.mjs v1.2.0`: the description of a release, written from the commits
// since the previous one. The app shows it as-is, so maintainers can edit it afterwards
// (docs/releasing.md). Keep the "Database changes" and "Breaking changes" headings: the app reads them.
import { execFileSync } from 'node:child_process'

const tag = process.argv[2]
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  console.error('Usage: node scripts/release-notes.mjs vX.Y.Z')
  process.exit(1)
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const lines = (text) => text.split('\n').filter(Boolean)
try {
  git('rev-parse', '--verify', '-q', `refs/tags/${tag}`)
} catch {
  console.error(`There is no tag ${tag} in this clone. Create it, or fetch the tags.`)
  process.exit(1)
}
const previous = lines(git('tag', '--list', 'v*.*.*', '--merged', tag, '--sort=-version:refname'))
  .find((name) => /^v\d+\.\d+\.\d+$/.test(name) && name !== tag)

const sections = [
  '<!-- Highlights: replace this comment with a few sentences on what changes for users. Comments are not shown. -->',
]
if (!previous) sections.push('The first release.')
else {
  const groups = { breaking: [], feat: [], fix: [], other: [] }
  const log = git('log', '--no-merges', '--format=%s%x00%b%x01', `${previous}..${tag}`)
  for (const entry of log.split('\x01')) {
    const [subject, body = ''] = entry.trim().split('\x00')
    if (!subject) continue
    const [, type = '', scope, bang, text = subject] = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/.exec(subject) ?? []
    const line = `- ${scope ? `**${scope}:** ` : ''}${text}`
    const group = bang || /^BREAKING[ -]CHANGE:/m.test(body) ? 'breaking' : type === 'feat' || type === 'fix' ? type : 'other'
    groups[group].push(line)
  }
  const add = (heading, items) => items.length && sections.push(`## ${heading}\n\n${items.join('\n')}`)
  add('⚠️ Breaking changes', groups.breaking)
  const migrations = lines(git('diff', '--name-only', '--no-renames', '--diff-filter=A', previous, tag, '--', 'apps/backend/supabase/migrations'))
  if (migrations.length) {
    sections.push(`## ⚠️ Database changes

This release adds database migrations. The updater backs up a local database before applying them. For a hosted Supabase, apply them yourself (docs/supabase-setup.md).

${migrations.map((file) => `- \`${file.split('/').pop()}\``).join('\n')}`)
  }
  add('New features', groups.feat)
  add('Fixes', groups.fix)
  add('Other changes', groups.other)
  const repository = process.env.GITHUB_REPOSITORY
  if (repository) sections.push(`**Full changelog:** https://github.com/${repository}/compare/${previous}...${tag}`)
}
console.log(sections.join('\n\n'))
