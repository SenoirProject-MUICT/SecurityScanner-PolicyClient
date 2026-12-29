// Release notes helpers. The app marks a release as changing the database when the notes contain a
// heading like "## Database changes" (services/updates.py). GitHub writes the rest of the notes from
// the commits; this module adds only that part when migrations were added.
import path from 'node:path'

// Keep this in step with MIGRATIONS_HEADING in apps/backend/src/policydesk_api/services/updates.py.
export const DATABASE_HEADING = /^#{1,6}[^\w\n]*database changes\b/im

export function hasDatabaseHeading(notes) {
  return DATABASE_HEADING.test(String(notes ?? ''))
}

export function databaseChangesSection(files = []) {
  const names = files.map((file) => path.basename(String(file))).filter(Boolean)
  if (!names.length) return ''
  const list = names.map((name) => `- \`${name}\``).join('\n')
  return [
    '## ⚠️ Database changes',
    '',
    'This release adds database migrations. The updater backs up a local database before applying them. For a hosted Supabase, apply them yourself (docs/supabase-setup.md).',
    '',
    list,
  ].join('\n')
}

export function ensureDatabaseHeading(notes, files = []) {
  const text = String(notes ?? '')
  const section = databaseChangesSection(files)
  if (!section || hasDatabaseHeading(text)) return { notes: text, changed: false }
  const base = text.replace(/\s+$/, '')
  return { notes: base ? `${base}\n\n${section}` : section, changed: true }
}
