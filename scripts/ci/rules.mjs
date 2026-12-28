// Reads .github/ci-rules.yml. It uses a tiny subset of YAML (nested maps, "key: value", # comments)
// so that CI scripts need no dependencies.
import { readFileSync } from 'node:fs'

export const RULES_FILE = new URL('../../.github/ci-rules.yml', import.meta.url)
export const TRIGGERS = ['pull_request', 'push', 'schedule', 'manual']

export function parseRules(text) {
  const root = {}
  const stack = [{ indent: -1, map: root }]
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '').trimEnd()
    if (!line.trim()) continue
    const indent = line.length - line.trimStart().length
    const match = /^([\w-]+):\s*(.*)$/.exec(line.trim())
    if (!match) throw new Error(`ci-rules.yml: cannot read "${raw}"`)
    while (stack.at(-1).indent >= indent) stack.pop()
    const [, key, value] = match
    if (value === '') {
      const map = {}
      stack.at(-1).map[key] = map
      stack.push({ indent, map })
    } else {
      stack.at(-1).map[key] = value.replace(/^"(.*)"$/, '$1')
    }
  }
  return validate(root)
}

function validate(rules) {
  const names = Object.keys(rules.jobs ?? {})
  for (const [name, job] of Object.entries(rules.jobs ?? {})) {
    for (const trigger of TRIGGERS) {
      if (!/^(yes|no|trusted|(?:affected|modified):[\w,-]+)$/.test(job[trigger] ?? '')) throw new Error(`ci-rules.yml: ${name}.${trigger} must be yes, no, trusted, affected:<projects> or modified:<watch>`)
      if (/^affected:/.test(job[trigger]) && trigger !== 'pull_request') throw new Error(`ci-rules.yml: ${name}.${trigger}: affected: only works for pull_request`)
      if (/^modified:/.test(job[trigger]) && !['pull_request', 'push'].includes(trigger)) throw new Error(`ci-rules.yml: ${name}.${trigger}: modified: only works for pull_request and push`)
    }
    if (job.needs && !names.includes(job.needs) && job.needs !== 'e2e') throw new Error(`ci-rules.yml: ${name}.needs names an unknown job`)
  }
  for (const trigger of ['push', 'schedule', 'manual']) {
    if (!['always', 'changes', 'never'].includes(rules.notify?.[trigger])) throw new Error(`ci-rules.yml: notify.${trigger} must be always, changes or never`)
  }
  return rules
}

export const loadRules = () => parseRules(readFileSync(RULES_FILE, 'utf8'))
