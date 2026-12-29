import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'

// `pnpm help:check`: one broken page for each rule gives the right file, line and advice.

let root: string
test.beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'help-check-')) })
test.afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (file: string, source: string) => {
  mkdirSync(path.join(root, 'docs/help', path.dirname(file)), { recursive: true })
  writeFileSync(path.join(root, 'docs/help', file), source)
}

function check(env: Record<string, string> = {}) {
  const run = spawnSync('node', ['scripts/help/check.mjs', path.join(root, 'docs/help')], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '', ...env },
  })
  return { status: run.status, output: run.stdout + run.stderr }
}

/** Line 3 of docs/help/api/README.md is the broken one. */
const rules: [rule: string, broken: string, advice: string][] = [
  ['a link to a page that does not exist', '[All](lists.md)', 'This link goes to “lists.md”, which does not exist. Files here: README.md, list.md.'],
  ['a link to a folder that does not exist', '[All](../apis/list.md)', 'This link goes to “../apis/list.md”, which does not exist. Topic folders: api, scanner.'],
  ['a link to the writers’ guide, which is not a page', '[Guide](../README.md)', 'This link goes to “../README.md”, which is not a help page.'],
  ['a link that leaves the help folder', '[Old](../../api/list.md)', 'This link goes to “../../api/list.md”, which is not a help page.'],
  ['a link to a heading on another page', '[Other](list.md#other-answer)', 'There is no heading “#other-answer” in list.md. Closest: #other-answers.'],
  ['a link to a heading on this page', '[Below](#get-a-kye)', 'There is no heading “#get-a-kye” in README.md. Closest: #get-a-key.'],
  ['a heading link written as a reference', '[Other]: list.md#nowhere', 'There is no heading “#nowhere” in list.md. Closest: #other-answers.'],
  ['a link to an address that is not allowed', '[Run](javascript:alert)', 'links can only go to'],
  ['HTML', '<script>alert(1)</script>', 'HTML is not allowed (<script>).'],
  ['a picture with no description', '![](images/a.png)', 'This picture has no description.'],
  ['a picture that is not there', '![Hook](images/hook.png)', 'The picture “images/hook.png” does not exist.'],
  ['a second title', '# Again', 'This page has a second title.'],
  ['example JSON that is not valid', '```json\n{"a": 1,}\n```', 'This example is not valid JSON.'],
  ['example JSON with comments that is not valid', '```jsonc\n// a\n{"a": }\n```', 'This example is not valid JSON once the comments are gone.'],
]

const keys: [kind: string, key: string][] = [
  ['an API key of this app', `pdk_live_${'a1B2'.repeat(11).slice(0, 43)}`],
  ['a GitHub token', `ghp_${'a1B2'.repeat(9)}`],
  ['a fine-grained GitHub token', `github_pat_${'a1B2'.repeat(9)}`],
  ['an AWS key', 'AKIAIOSFODNN7ABCDEFG'],
  ['a secret key', `sk-proj-${'a1B2'.repeat(8)}`],
  ['a Supabase key', `sb_secret_${'a1B2'.repeat(8)}`],
  ['a sign-in token', `eyJ${'a1B2'.repeat(5)}.eyJ${'a1B2'.repeat(5)}.${'a1B2'.repeat(5)}`],
  ['a private key', '-----BEGIN RSA PRIVATE KEY-----'],
]

const list = '# List\n\n## Other answers\n'
const readme = (line: string) => `# All\n\n${line}\n\n## Get a key\n`
const site = (line: string) => {
  put('api/README.md', readme(line))
  put('api/list.md', list)
  put('api/images/a.png', 'png')
  put('scanner/README.md', '# Scanner')
}

test.describe('rules', () => {
  for (const [rule, broken, advice] of rules) {
    test(`refuses ${rule}`, () => {
      site(broken)
      const { status, output } = check()
      expect(status).toBe(1)
      expect(output).toContain('docs/help/api/README.md:3\n  ')
      expect(output).toContain(advice)
      expect(output).toContain('1 problem in 1 page. The other 2 pages are fine.')
    })
  }

  for (const [kind, key] of keys) {
    test(`refuses what looks like ${kind}, without printing it`, () => {
      site(`Use \`${key}\` here.`)
      const { status, output } = check({ GITHUB_ACTIONS: 'true' })
      expect(status).toBe(1)
      expect(output).toContain('docs/help/api/README.md:3\n  This looks like a real key.')
      expect(output).not.toContain(key)
    })
  }

  test('looks for keys in the settings and in the writers’ guide too', () => {
    site('Fine.')
    put('README.md', `Guide\n\nghp_${'a1B2'.repeat(9)}`)
    put('scanner/README.md', `---\nmenu: ghp_${'a1B2'.repeat(9)}\n---\n# Scanner`)
    const { output } = check()
    expect(output).toContain('docs/help/README.md:3\n  This looks like a real key.')
    expect(output).toContain('docs/help/scanner/README.md:2\n  This looks like a real key.')
  })

  test('refuses a setting that does not exist, and a topic name outside a README.md', () => {
    site('Fine.')
    put('api/list.md', '---\nordr: 2\ntopic: X\n---\n# List\n\n## Other answers')
    const { output } = check()
    expect(output).toContain('docs/help/api/list.md:2\n  “ordr” is not a setting. Did you mean “order”?')
    expect(output).toContain('docs/help/api/list.md:3\n  Only a topic’s README.md names the topic.')
  })

  test('passes good links, placeholders and heading links', () => {
    site('[a](list.md) [b](list.md#other-answers) [c](#get-a-key) [d](../scanner/README.md) [e](https://typesafe.ai/) `pdk_live_<43 characters>` `$POLICYDESK_API_KEY`')
    expect(check()).toEqual({ status: 0, output: '3 help pages are fine.\n' })
  })

  // These links are made with no place in the file, unlike every other link.
  for (const [kind, text] of [['a web address', 'See [https://example.com]'], ['an email address', '[ask help@example.com]']]) {
    test(`passes ${kind} written inside square brackets`, () => {
      site(text)
      expect(check()).toEqual({ status: 0, output: '3 help pages are fine.\n' })
    })
  }

  test('passes every page in docs/help and docs/help-th', () => {
    const run = spawnSync('pnpm', ['-s', 'help:check'], { encoding: 'utf8' })
    expect(run.stdout + run.stderr).toMatch(/^\d+ help pages are fine\. \d+ Thai help pages are fine\.\n$/)
    expect(run.status).toBe(0)
  })
})

test('on a pull request each message sits on its line, and page text cannot add workflow commands', () => {
  put('api/README.md', '---\n"x\\n::warning::injected": 1\n---\n# All\n\n[All](100%25.txt)')
  const { status, output } = check({ GITHUB_ACTIONS: 'true' })
  expect(status).toBe(1)
  expect(output).toContain('::error file=docs/help/api/README.md,line=6::“100%2525.txt”: links can only go to')
  expect(output.split('\n').filter((line) => /^\s*::/.test(line)).every((line) => line.startsWith('::error file='))).toBe(true)
})
