import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Node } from '../../../scripts/help/render.mjs'

// The build step that turns a help page's Markdown into what the browser draws. No browser needed.

// The scripts are ES modules, as are the libraries they use, so they are loaded with import().
let renderPage: typeof import('../../../scripts/help/render.mjs').renderPage
let readHelpSite: typeof import('../../../scripts/help/site.mjs').readHelpSite
let SERVER: string
test.beforeAll(async () => {
  ({ renderPage } = await import('../../../scripts/help/render.mjs'))
  ;({ readHelpSite, SERVER } = await import('../../../scripts/help/site.mjs'))
})

const render = (body: string, assets: string[] = []) =>
  renderPage({ source: `# Title\n\n${body}`, file: 'docs/help/api/list.md', exists: (asset) => assets.includes(asset) })

const all = (node: Node, match: (node: Node) => boolean): Node[] =>
  [...(match(node) ? [node] : []), ...(node.children ?? []).flatMap((child) => all(child, match))]
const tags = (node: Node, tagName: string) => all(node, (item) => item.tagName === tagName)
const classed = (node: Node, name: string) => all(node, (item) => [item.properties?.className ?? []].flat().includes(name))
const text = (node: Node): string => node.value ?? (node.children ?? []).map(text).join('')

async function tree(body: string, assets: string[] = []) {
  const page = await render(body, assets)
  expect(page.errors).toEqual([])
  return page.tree
}
const messages = async (body: string, assets: string[] = []) =>
  (await render(body, assets)).errors.map((error) => `${error.line} ${error.message}`)

test.describe('the page and its settings', () => {
  test('reads the settings, the title and the introduction', async () => {
    const page = await renderPage({
      source: '---\nmenu: A page\norder: 2\n---\n\n# Read a page\n\nUse a `regular` key.\n\nMore.\n',
      file: 'docs/help/api/list.md', exists: () => false,
    })
    expect(page.errors).toEqual([])
    expect(page.meta).toEqual({ menu: 'A page', order: 2 })
    expect(page.title).toBe('Read a page')
    expect(text(classed(page.tree, 'intro')[0])).toBe('Use a regular key.')
  })

  test('names a misspelled setting and the line it is on', async () => {
    const page = await renderPage({ source: '---\nmenu: A\nordr: 2\n---\n# T\n', file: 'docs/help/a/b.md', exists: () => false })
    expect(page.errors).toEqual([{ file: 'docs/help/a/b.md', line: 3, message: '“ordr” is not a setting. Did you mean “order”?' }])
  })

  test('wants exactly one title', async () => {
    const none = await renderPage({ source: 'Hello\n', file: 'x.md', exists: () => false })
    expect(none.errors.map((error) => error.message)).toEqual(['This page has no title. Start it with “# Its title”.'])
    expect(await messages('# Another')).toEqual(['3 This page has a second title. Use “##” for a heading inside the page.'])
  })

  test('gives headings the same addresses GitHub does', async () => {
    const page = await tree('## Get a key\n\n## Get a key\n\n### What `304` means?')
    expect(tags(page, 'help-heading').map((heading) => heading.properties?.id)).toEqual(['get-a-key', 'get-a-key-1', 'what-304-means'])
  })

  test('lists the main headings once there are three', async () => {
    expect(tags(await tree('## A\n\n## B'), 'help-toc')).toEqual([])
    const [toc] = tags(await tree('Intro.\n\n## A\n\n## B\n\n## C'), 'help-toc')
    expect(JSON.parse(String(toc.properties?.items))).toEqual([['a', 'A'], ['b', 'B'], ['c', 'C']])
  })
})

test.describe('nothing but Markdown gets in', () => {
  for (const [name, source] of [
    ['a script', '<script>alert(1)</script>'],
    ['an event handler', 'Hello <img src=x onerror=alert(1)>'],
    ['a comment', '<!-- note -->'],
    ['a fold tag with attributes', '<details open><summary>A</summary>\n\nB\n\n</details>'],
    ['markup inside a summary', '<details><summary><b onclick=x()>A</b></summary>\n\nB\n\n</details>'],
    ['HTML in a table', '| A | B |\n| - | - |\n| <br> | 2 |'],
    ['HTML after a fold tag', '<details><summary>A</summary><iframe src="https://x.test"></iframe>\n\nB\n\n</details>'],
  ]) {
    test(`refuses ${name}`, async () => {
      expect((await messages(source)).join(' ')).toContain('HTML is not allowed')
    })
  }

  test('refuses a fold that is never closed, or closed twice', async () => {
    expect((await messages('<details><summary>A</summary>\n\nB')).join(' ')).toContain('no </details>')
    expect((await messages('B\n\n</details>')).join(' ')).toContain('no <details>')
  })

  test('builds a fold from the two tags', async () => {
    const page = await tree('<details><summary>Run `this`</summary>\n\nHidden.\n\n</details>')
    const [fold] = tags(page, 'details')
    expect(text(tags(fold, 'summary')[0])).toBe('Run this')
    expect(tags(fold, 'code')).toHaveLength(1)
    expect(text(classed(fold, 'body')[0]).trim()).toBe('Hidden.')
  })

  for (const url of [
    'javascript:alert(1)', 'JavaScript:alert(1)', '&#106;avascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'http://example.com',
    '//example.com/a', '/help/api', '..\\list.md', 'page.html', '<java\tscript:alert(1)>',
  ]) {
    test(`refuses a link to ${url}`, async () => {
      const found = await messages(`[x](${url})`)
      // A target Markdown does not read as a link stays as harmless text.
      if (!found.length) expect(tags(await tree(`[x](${url})`), 'a')).toEqual([])
      else expect(found.join(' ')).toContain('links can only')
    })
  }

  test('refuses the same targets written as reference links and pictures', async () => {
    expect((await messages('[x][a]\n\n[a]: javascript:alert(1)')).join(' ')).toContain('links can only')
    expect((await messages('![x](https://example.com/a.png)')).join(' ')).toContain('picture')
    expect((await messages('![x](../../secret.png)', ['../../secret.png'])).join(' ')).toContain('images/')
  })

  test('keeps https, mail and file links, and points files at their help page', async () => {
    const page = await tree('[a](https://github.com) [b](mailto:a@b.co) [c](try.md) [q](try.md?endpoint=list) [d](README.md#get-a-key) [e](../scanner/README.md) [f](#here)')
    expect(tags(page, 'a').map((link) => link.properties?.href))
      .toEqual(['https://github.com', 'mailto:a@b.co', '/help/api/try', '/help/api/try?endpoint=list', '/help/api#get-a-key', '/help/scanner', '#here'])
  })
})

test.describe('the richer pieces', () => {
  test('colours code by line and keeps the text to copy', async () => {
    const page = await tree('```yaml title="job.yml"\nname: x\n  # why\n```')
    const [code] = tags(page, 'help-code')
    expect(code.properties).toMatchObject({ label: 'YAML', file: 'job.yml', raw: 'name: x\n  # why' })
    expect(classed(code, 'ln')).toHaveLength(2)
    expect(text(classed(code, 'k')[0])).toContain('name')
    expect(text(classed(code, 'c')[0])).toContain('# why')
  })

  test('keeps a line’s indentation from being a place to wrap', async () => {
    const [, second] = classed(await tree('```sh\ncurl x \\\n  "https://a.test"\n```'), 'ln')
    expect(text(classed(second, 'in')[0])).toBe('  ')
    expect(text(second)).toBe('  "https://a.test"')
  })

  test('refuses a language it cannot colour', async () => {
    expect((await messages('```nonsense\nx\n```')).join(' ')).toContain('“nonsense”')
  })

  test('shows a one-line http block as an address', async () => {
    const [address] = tags(await tree('```http\nGET https://policy.example.com/api/v1/scanner/policies\n```'), 'help-address')
    expect(address.properties).toMatchObject({ method: 'GET', url: `${SERVER}/api/v1/scanner/policies` })
  })

  test('marks this server’s address everywhere, so the app can put in its own', async () => {
    const page = await tree('At https://policy.example.com now.\n\n```sh\ncurl "https://policy.example.com/api/v1"\n```')
    expect(JSON.stringify(page)).not.toContain('policy.example.com')
    expect(tags(page, 'help-code')[0].properties?.raw).toBe(`curl "${SERVER}/api/v1"`)
  })

  test('turns a list of bold names with blocks into choices', async () => {
    const page = await tree('- **curl**\n\n  ```sh\n  curl x\n  ```\n\n- **Postman**\n\n  1. Press **Send**.')
    const choices = tags(page, 'help-choice')
    expect(choices.map((choice) => choice.properties?.label)).toEqual(['curl', 'Postman'])
    expect(tags(choices[1], 'ol')).toHaveLength(1)
    expect(tags(page, 'ul')).toEqual([])
    expect(tags(await tree('- **Bold** words\n- more'), 'help-choices')).toEqual([])
  })

  test('folds a list of status answers after its first line', async () => {
    const page = await tree('- `304` **Nothing changed.** Keep it.\n  You sent the tag.\n- `429` **Too many calls.** Wait.\n\n  ```json\n  {}\n  ```\n- `401` **No.**')
    const [list] = classed(page, 'answers')
    const rows = classed(list, 'f')
    expect(rows.map((row) => row.tagName)).toEqual(['details', 'details', 'div'])
    expect(classed(list, 'code3').map((code) => [text(code), code.properties?.className])).toEqual(
      [['304', ['code3', 'ok']], ['429', ['code3', 'wait']], ['401', ['code3', 'bad']]])
    expect(text(classed(rows[0], 'what')[0])).toBe('Nothing changed. Keep it.')
    expect(text(classed(rows[0], 'body')[0]).trim()).toBe('You sent the tag.')
    expect(tags(rows[1], 'help-code')).toHaveLength(1)
  })

  test('explains an answer line by line from its comments', async () => {
    const page = await tree('```jsonc\n{\n  // How many.\n  "count": 1,\n  // All of them.\n  "policies": []\n}\n```')
    const rows = tags(classed(page, 'anno')[0], 'li')
    expect(rows.map((row) => row.properties?.style)).toEqual(['--i:0', '--i:1', '--i:1', '--i:0'])
    expect(rows.map((row) => classed(row, 'ex').map(text).join(''))).toEqual(['', 'How many.', 'All of them.', ''])
    expect(text(tags(rows[1], 'code')[0])).toBe('"count": 1,')
  })

  test('keeps the answer without its explanations for the Copy button', async () => {
    const [answer] = tags(await tree('```jsonc\n{\n  // At https://policy.example.com.\n  "url": "https://policy.example.com/x"\n}\n```'), 'help-explained')
    expect(answer.properties?.raw).toBe(`{\n  "url": "${SERVER}/x"\n}`)
  })

  test('wants the example to be valid JSON once the comments are gone', async () => {
    expect(await messages('```jsonc\n{\n  "a": 1,\n}\n```')).toEqual([expect.stringMatching(/^3 This example is not valid JSON/)])
  })

  test('marks the five kinds of note and leaves quotes alone', async () => {
    const page = await tree(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((kind) => `> [!${kind}]\n> Text.`).join('\n\n') + '\n\n> Said.')
    expect(tags(page, 'help-note').map((note) => [note.properties?.kind, text(note).trim()])).toEqual(
      ['note', 'tip', 'important', 'warning', 'caution'].map((kind) => [kind, 'Text.']))
    expect(tags(page, 'blockquote')).toHaveLength(1)
  })

  test('reads a two-column table as names and meanings, and keeps headings for more', async () => {
    const pairs = await tree('| Role | Can |\n| - | - |\n| Owner | All |')
    expect(tags(pairs, 'table')).toEqual([])
    expect([text(tags(pairs, 'dt')[0]), text(tags(pairs, 'dd')[0])]).toEqual(['Owner', 'All'])
    const compare = await tree('| Key | Reads | Calls |\n| - | - | - |\n| Scanner | All | 30 |')
    expect(tags(compare, 'table')).toHaveLength(1)
    expect(classed(compare, 'ch').map(text)).toEqual(['Reads', 'Calls'])
    expect(tags(compare, 'th').map(text)).toEqual(['Key', 'Reads', 'Calls', 'Scanner'])
  })

  test('captions a picture and pairs it with its dark version', async () => {
    const page = await renderPage({
      source: '# T\n\n![The setup](images/setup.svg)\n*What you see.*', file: 'docs/help/api/list.md',
      exists: (asset) => ['images/setup.svg', 'images/setup.dark.svg'].includes(asset),
    })
    expect(page.errors).toEqual([])
    expect(page.assets).toEqual(['images/setup.svg', 'images/setup.dark.svg'])
    expect(tags(page.tree, 'img').map((image) => image.properties?.alt)).toEqual(['The setup', 'The setup'])
    expect(text(tags(page.tree, 'figcaption')[0])).toBe('What you see.')
  })

  test('wants every picture described and present', async () => {
    expect(await messages('![](images/a.png)', ['images/a.png'])).toEqual([expect.stringContaining('no description')])
    expect(await messages('![A](images/a.png)')).toEqual([expect.stringContaining('“images/a.png” does not exist')])
  })

  test('says which tasks are done', async () => {
    const page = await tree('- [x] Connected\n- [ ] Scanned')
    expect(tags(page, 'input')).toEqual([])
    expect(classed(page, 'task').map((box) => box.properties?.ariaLabel)).toEqual(['Done', 'Not done'])
  })
})

test.describe('the folder', () => {
  let dir: string
  test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'help-site-')) })
  test.afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const put = (file: string, source: string) => {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
    writeFileSync(path.join(dir, file), source)
  }

  test('makes topics and pages from folders and files, in their order', async () => {
    put('README.md', '# How to write a help page')
    put('api/README.md', '---\ntopic: API\norder: 2\n---\n# All policies')
    put('api/list.md', '---\nmenu: A page at a time\norder: 2\n---\n# Read a page')
    put('api/webhooks.md', '# Webhooks')
    put('scanner/README.md', '---\ntopic: Scanner\norder: 1\n---\n# Add the scanner')
    const site = await readHelpSite(dir)
    expect(site.errors).toEqual([])
    expect(site.topics.map((topic) => [topic.name, topic.pages.map((page) => [page.route, page.menu])])).toEqual([
      ['Scanner', [['/help/scanner', 'Add the scanner']]],
      ['API', [['/help/api', 'All policies'], ['/help/api/list', 'A page at a time'], ['/help/api/webhooks', 'Webhooks']]],
    ])
    expect(site.pages.map((page) => page.route)).toEqual(site.topics.flatMap((topic) => topic.pages.map((page) => page.route)))
  })

  test('is empty when there is no folder yet', async () => {
    expect(await readHelpSite(path.join(dir, 'missing'))).toMatchObject({ pages: [], topics: [], errors: [] })
  })

  test('reports problems with the file they are in', async () => {
    put('api/README.md', '# A\n\n<script></script>')
    const site = await readHelpSite(dir)
    expect(site.errors).toEqual([expect.objectContaining({ line: 3, file: expect.stringMatching(/api\/README\.md$/) })])
  })
})

test.describe('shapes the real pages use', () => {
  test('a status answer with a link in its first line stays open, so the link is not inside a button', async () => {
    const page = await tree('- `413` **Too many.** Read them [a page at a time](#a).\n\n  More about it.\n')
    expect(tags(page, 'summary')).toHaveLength(0)
    expect(tags(page, 'a')).toHaveLength(1)
    expect(text(page)).toContain('More about it.')
  })

  test('a fold title with a link is refused', async () => {
    expect((await messages('<details><summary>See [this](#a)</summary>\n\nB\n\n</details>')).join(' ')).toContain('cannot hold a link')
  })

  test('keeps a code block after a numbered list, two requests in one block and code in a fold', async () => {
    const page = await tree('1. One\n2. Two\n\n```sh\ncurl https://policy.example.com/a\ncurl -d \'{"p": "<your password>"}\' https://policy.example.com/b\n```\n\nBranch `check (<branch>)`.\n\n<details><summary>More</summary>\n\n```json\n{"a": "<id>"}\n```\n\n</details>')
    const [first, folded] = tags(page, 'help-code')
    expect(tags(page, 'ol')).toHaveLength(1)
    expect(first.properties!.raw).toBe(`curl ${SERVER}/a\ncurl -d '{"p": "<your password>"}' ${SERVER}/b`)
    expect(folded.properties!.raw).toBe('{"a": "<id>"}')
    expect(tags(tags(page, 'details')[0], 'help-code')).toHaveLength(1)
    expect(text(page)).toContain('check (<branch>)')
  })
})
