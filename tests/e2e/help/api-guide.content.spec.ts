import fs from 'node:fs'
import path from 'node:path'
import { root } from '../support/env'
import { expect, test } from '../support/fixtures'

// The help pages are written by hand, so they are held to the API's own source: the Pydantic models
// and the route files. No page is opened, and nothing here depends on the help renderer.

const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const backend = (file: string) => read(`apps/backend/src/policydesk_api/${file}`)
const camel = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())

/** The field names a Pydantic model sends, its parent's included. */
function fields(file: string, model: string): string[] {
  const source = backend(file)
  const header = source.match(new RegExp(`^class ${model}\\((\\w+)\\):$`, 'm'))
  if (!header) throw new Error(`${model} is not in ${file}`)
  const body = source.slice(header.index! + header[0].length).split(/^(?=\S)/m)[0]
  const own = [...body.matchAll(/^ {4}([a-z_]+):/gm)].map(([, name]) => camel(name)).filter((name) => name !== 'modelConfig')
  return header[1] === 'BaseModel' ? own : [...fields(file, header[1]), ...own]
}

/** Every `jsonc` block of a page, without its comment lines, parsed. */
function examples(page: string): Record<string, unknown>[] {
  return [...read(page).matchAll(/^[ \t]*```jsonc\n([\s\S]*?)^[ \t]*```/gm)]
    .map(([, block]) => JSON.parse(block.replace(/^\s*\/\/.*$/gm, '')))
}

/** Status codes of the bullets that start with a number in backticks. */
const answers = (page: string) => new Set([...read(page).matchAll(/^- `(\d{3})` /gm)].map(([, code]) => Number(code)))

/** The codes a route declares, plus 422 (parameter validation) and 503 (maintenance, busy). */
function declared(route: string, start: string): number[] {
  const source = backend(route)
  const from = source.indexOf(start)
  if (from < 0) throw new Error(`${start} is not in ${route}`)
  const block = source.slice(from).split(/^\)?\}?\n(?=\S|def )/m)[0]
  const codes = [...block.matchAll(/^\s+(\d{3}): \{/gm)].map(([, code]) => Number(code))
  return [...new Set([...codes, 422, 503])].filter((code) => code !== 200).sort()
}

const guide = 'docs/help/api/README.md'
const list = 'docs/help/api/list.md'
const scanner = 'docs/help/scanner/README.md'
const pages = [guide, list, scanner, 'docs/help/README.md']

test.describe('Help pages match the API', () => {
  test('the all-policies example has exactly the fields the API sends', () => {
    const [body] = examples(guide)
    const [policy] = body.policies as Record<string, unknown>[]
    const schema = 'schemas/scanner_policy.py'
    expect(Object.keys(body)).toEqual(fields(schema, 'ScannerPoliciesResponse'))
    expect(Object.keys(policy).sort()).toEqual(fields(schema, 'ScannerPolicy').sort())
  })

  test('the one-page example has exactly the fields the API sends', () => {
    const [body] = examples(list)
    const [policy] = body.items as Record<string, unknown>[]
    const schema = 'schemas/policy.py'
    expect(Object.keys(body)).toEqual(fields(schema, 'PolicyPageResponse'))
    expect(Object.keys(policy).sort()).toEqual(fields(schema, 'PolicyResponse').sort())
  })

  test('every status answer of both calls is listed', () => {
    const scannerCodes = declared('api/v1/routes/scanner_policies.py', '_SCANNER_RESPONSES: dict')
    expect(scannerCodes).toEqual([304, 400, 401, 403, 413, 422, 429, 503])
    expect([...answers(guide)].sort()).toEqual(scannerCodes)

    const listCodes = declared('api/v1/routes/external_policies.py', '    responses={')
    expect(listCodes).toEqual([400, 401, 403, 422, 429, 503])
    expect([...answers(list)].sort()).toEqual(listCodes)
  })

  test('every request in the pages is an address the API has, with parameters it takes', () => {
    const allowed: Record<string, string[]> = {
      '/api/v1/scanner/policies': ['on', 'enabled'],
      '/api/v1/workspaces/$WORKSPACE_ID/policies': ['status', 'severity', 'on', 'limit', 'offset'],
      '/api/v1/workspaces/{workspaceId}/policies': [],
      '/api/v1/auth/sign-in': [],
      '/api/v1/api-keys': ['workspace_id'],
      '/api/v1/api-keys/$KEY_ID/revoke': ['workspace_id'],
    }
    const urls = pages.flatMap((page) => [...read(page).matchAll(/https:\/\/policy\.example\.com(\/[^\s"'`)]*)/g)].map(([, url]) => url))
    expect(urls.length).toBeGreaterThan(5)
    for (const url of urls) {
      const [address, query = ''] = url.split('?')
      expect(Object.keys(allowed), url).toContain(address)
      for (const [name, value] of new URLSearchParams(query)) {
        expect(allowed[address], url).toContain(name)
        if (name === 'enabled') expect(value).toBe('true')
      }
    }
  })

  test('links between the pages and their headings lead somewhere, and no real key is written', () => {
    const slug = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')
    const anchors = (file: string) => [...read(file).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => slug(heading))
    const operations = ['install', 'updating', 'operating', 'troubleshooting', 'development', 'supabase-setup'].map((name) => `docs/${name}.md`)
    for (const page of [...pages, ...operations, 'docs/api-keys.md', 'docs/policies-api.md', 'README.md', 'CONTRIBUTING.md', 'apps/client/README.md', 'apps/backend/README.md']) {
      const prose = read(page).replace(/^[ \t]*(`{3,})[\s\S]*?^[ \t]*\1/gm, '').replace(/`[^`\n]*`/g, '')
      for (const [, target] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?|mailto):/.test(target)) continue
        const [address, anchor] = target.split('#')
        // A query chooses something on a page the app draws, such as the call to try.
        const [file] = address.split('?')
        const linked = file ? path.join(path.dirname(page), file) : page
        expect(fs.existsSync(path.join(root, linked)), `${page} → ${target}`).toBe(true)
        if (anchor) expect(anchors(linked), `${page} → ${target}`).toContain(anchor)
      }
      expect(read(page), page).not.toMatch(/pdk_live_[A-Za-z0-9_-]{8}/)
    }
  })
})
