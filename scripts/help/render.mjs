// Turns one help page into the element tree the app draws. Everything a page can hold is decided here,
// at build time: the page is data, and anything this file does not know how to draw is refused.
import path from 'node:path'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import { parse as parseYaml } from 'yaml'
import { LANGUAGES, highlight } from './highlight.mjs'

/** Stands for this server's address until the page is shown. One character, so colouring never splits it. */
export const SERVER = '\uE000'
const PLACEHOLDER = 'https://policy.example.com'

const SETTINGS = { menu: 'string', order: 'number', topic: 'string', app: 'boolean' }
const NOTE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/
const FOLD_TAG = /\s*(?:<details>\s*<summary>([^<>]*)<\/summary>|(<\/details>))\s*/y
const PICTURE = /^images\/[\w-]+(?:\.[\w-]+)*\.(?:png|jpe?g|webp|gif|svg)$/i
const PAGE_LINK = /^((?:\.{1,2}\/)*(?:[\w-]+\/)*[\w-]+\.md)(\?[a-z]+=[a-z-]+)?(#[\p{L}\p{M}\p{N}_-]*)?$/u

/** The shapes real keys and tokens have. A placeholder such as <your key> matches none of them. */
export const KEYS = /pdk_live_[\w-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{30,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bsk-[\w-]{20,}|\bsb_secret_[\w-]{20,}|\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/g

/** The lines holding something that looks like a real key. The key itself is never repeated. */
export const keyErrors = (source, file) => source.split('\n').flatMap((text, index) => text.match(KEYS)
  ? [{ file, line: index + 1, message: 'This looks like a real key. Replace it with a placeholder such as <your key>. If it was real, revoke it now.' }]
  : [])

const markdown = unified().use(remarkParse).use(remarkGfm)
const toHast = unified().use(remarkRehype)

/** A node that becomes exactly this element. */
const element = (tagName, properties, children = []) => ({ type: 'helpElement', data: { hName: tagName, hProperties: properties }, children })
const box = (tagName, className, children) => element(tagName, className ? { className: className.split(' ') } : {}, children)
const textNode = (value) => ({ type: 'text', value })
const plain = (node) => node.value ?? (node.children ?? []).map(plain).join('')

/** The address of a page, from its path inside docs/help. */
export const routeOf = (relative) => `/help/${relative.replace(/(^|\/)README\.md$/, '').replace(/\.md$/, '')}`.replace(/\/$/, '')

export async function renderPage({ source, file, exists }) {
  const errors = keyErrors(source, file)
  const fail = (node, message) => errors.push({ file, line: node?.position?.start.line ?? node?.line ?? 1, message })
  const { meta, body } = readSettings(source.replace(/\r\n?/g, '\n'), fail)
  if (Object.hasOwn(meta, 'topic') && path.basename(file) !== 'README.md') fail({ line: 1 + source.split('\n').findIndex((line) => line.startsWith('topic:')) }, 'Only a topic’s README.md names the topic.')
  const root = markdown.parse(body.replaceAll(PLACEHOLDER, SERVER))

  buildFolds(root, fail)
  const assets = []
  const topic = path.posix.basename(path.posix.dirname(file.replaceAll('\\', '/')))
  const links = []
  check(root, { fail, exists, topic, links })

  const ids = new Map()
  const sections = []
  let title
  for (const [index, node] of root.children.entries()) {
    if (node.type !== 'heading') continue
    const name = plain(node).replaceAll(SERVER, PLACEHOLDER)
    const id = slug(name, ids)
    if (node.depth === 1) {
      if (title !== undefined) fail(node, 'This page has a second title. Use “##” for a heading inside the page.')
      else {
        title = name
        const intro = root.children[index + 1]
        if (intro?.type === 'paragraph') intro.data = { hProperties: { className: ['intro'] } }
      }
    } else if (node.depth < 4) {
      if (node.depth === 2) sections.push([id, name])
      node.data = { hName: 'help-heading', hProperties: { level: node.depth, id } }
    }
  }
  if (title === undefined) fail(null, 'This page has no title. Start it with “# Its title”.')
  if (sections.length > 2) {
    const after = root.children.findIndex((node) => node.type === 'heading' && node.depth === 1)
    const intro = root.children[after + 1]?.data?.hProperties?.className?.includes('intro')
    root.children.splice(after + (intro ? 2 : 1), 0, element('help-toc', { items: JSON.stringify(sections) }))
  }

  await transform(root, { fail, exists, assets })
  const tree = await toHast.run(root)
  // The headings a link can point at: the ones the app gives an address.
  const anchors = root.children.flatMap((node) => node.data?.hName === 'help-heading' ? [node.data.hProperties.id] : [])
  return { meta, title: title ?? '', tree: clean(tree), assets, links, anchors, errors: errors.sort((a, b) => a.line - b.line) }
}

/** The settings block at the top. Its lines are blanked rather than removed, so line numbers stay true. */
function readSettings(source, fail) {
  const block = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source)
  if (!block) return { meta: {}, body: source }
  const body = '\n'.repeat(block[0].split('\n').length - 1) + source.slice(block[0].length)
  const lines = block[1].split('\n')
  const lineOf = (key) => ({ line: Math.max(0, lines.findIndex((line) => line.startsWith(`${key}:`))) + 2 })
  let values
  try {
    values = parseYaml(block[1]) ?? {}
  } catch (error) {
    fail({ line: (error.linePos?.[0].line ?? 1) + 1 }, 'The settings at the top cannot be read. Write each one as “name: value”.')
    return { meta: {}, body }
  }
  const meta = {}
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(SETTINGS, key)) fail(lineOf(key), `“${key}” is not a setting. Did you mean “${closest(key, Object.keys(SETTINGS))}”?`)
    else if (typeof value !== SETTINGS[key]) fail(lineOf(key), `“${key}” must be ${{ string: 'text', number: 'a number', boolean: 'true or false' }[SETTINGS[key]]}.`)
    else meta[key] = value
  }
  return { meta, body }
}

/** The two fold tags are the only HTML. They are read as text and become our own fold. */
function buildFolds(parent, fail) {
  if (!parent.children) return
  const open = [{ children: [] }]
  const add = (node) => open.at(-1).children.push(node)
  for (const node of parent.children) {
    const tags = node.type === 'html' ? foldTags(node.value) : null
    if (!tags) {
      if (node.type === 'html') refuseHtml(node, fail)
      else {
        buildFolds(node, fail)
        add(node)
      }
      continue
    }
    for (const tag of tags) {
      if (tag.summary !== undefined) open.push({ summary: tag.summary, at: node, children: [] })
      else if (open.length === 1) fail(node, 'This </details> has no <details> before it.')
      else {
        const fold = open.pop()
        const siblings = open.at(-1).children
        const made = foldElement(fold, fail)
        if (siblings.at(-1)?.folds) siblings.at(-1).children.push(made)
        else siblings.push({ ...box('div', 'folds', [made]), folds: true })
      }
    }
  }
  while (open.length > 1) fail(open.pop().at, 'This <details> has no </details> after it.')
  parent.children = open[0].children
}

function foldTags(html) {
  const tags = []
  FOLD_TAG.lastIndex = 0
  let end = 0
  for (let match; (match = FOLD_TAG.exec(html)); end = FOLD_TAG.lastIndex) tags.push({ summary: match[1] })
  return tags.length && end === html.length ? tags : null
}

function foldElement({ summary, at, children }, fail) {
  const [first] = markdown.parse(summary.trim()).children
  const title = first?.type === 'paragraph' ? first.children : [textNode(summary.trim())]
  if (title.some(holdsLink)) fail(at, 'A fold title cannot hold a link. Put the link inside the fold.')
  // The summary's own text is checked like the rest of the page, so it needs a line to report.
  for (const node of title) node.position = at.position
  return box('details', 'f', [box('summary', '', [box('b', '', title)]), box('div', 'body', children)])
}

/** A link inside a fold's title would be one control inside another. */
function holdsLink(node) {
  return node.type === 'link' || node.type === 'linkReference' || (node.children ?? []).some(holdsLink)
}

function refuseHtml(node, fail) {
  const tag = [...node.value.matchAll(/<\/?([a-z!][\w-]*)/gi)].map((match) => match[1])
    .find((name) => !['details', 'summary'].includes(name.toLowerCase()))
  fail(node, tag
    ? `HTML is not allowed (<${tag.startsWith('!') ? '!--' : tag}>). Use Markdown. Only <details> and <summary> may be used.`
    : 'HTML is not allowed here. Write “<details><summary>Title</summary>” on one line, then leave a blank line.')
}

/** Refuses HTML, unsafe links and pictures, and points links to .md files at their help page. */
function check(node, context) {
  const { fail, exists, topic } = context
  if (node.type === 'html') refuseHtml(node, fail)
  if (node.type === 'link' || node.type === 'definition') node.url = linkTarget(node, context)
  if (node.type === 'imageReference') fail(node, 'Write the picture as ![What it shows](images/name.png).')
  if (node.type === 'footnoteReference' || node.type === 'footnoteDefinition') fail(node, 'Footnotes are not supported. Say it in the text.')
  if (node.type === 'image') {
    if (!node.alt?.trim()) fail(node, 'This picture has no description. Write what it shows between the square brackets.')
    if (!PICTURE.test(node.url)) fail(node, 'A picture must be a file in the images/ folder next to the page.')
    else if (!exists(node.url)) fail(node, `The picture “${node.url}” does not exist. Check the file name.`)
  }
  if (!node.children) return
  node.children = node.children.filter((child) => {
    check(child, context)
    return child.type !== 'html'
  })
}

function linkTarget(node, { topic, fail, links }) {
  const { url } = node
  // Spaces and control characters are how a scheme gets past a check, so none are let through.
  if (![...url].some((character) => character <= ' ')) {
    const line = node.position?.start.line ?? 1
    if (/^#[^\\]*$/.test(url)) {
      links.push({ line, anchor: url.slice(1) })
      return url
    }
    if (/^(?:https:\/\/|mailto:)/i.test(url) || url.startsWith(SERVER)) return url
    const page = PAGE_LINK.exec(url)
    if (page) {
      // Whether that page and heading exist is checked once every page has been read.
      const target = path.posix.join(topic, page[1])
      links.push({ line, written: page[1], target, anchor: page[3]?.slice(1) })
      // The query chooses something on a page the app draws itself, such as the call to try.
      return routeOf(path.posix.join('/', target).slice(1)) + (page[2] ?? '') + (page[3] ?? '')
    }
  }
  fail(node, `“${url}”: links can only go to https:// addresses, mailto: addresses or .md files here.`)
  return '#'
}

async function transform(parent, context) {
  if (!parent.children) return
  for (const [index, node] of parent.children.entries()) {
    await transform(node, context)
    parent.children[index] = await convert(node, context)
  }
}

async function convert(node, context) {
  switch (node.type) {
    case 'code': return code(node, context)
    case 'list': return choices(node) ?? answers(node) ?? tasks(node)
    case 'blockquote': return note(node)
    case 'table': return table(node)
    case 'paragraph': return picture(node, context) ?? node
    case 'image': return image(node, node.url, context)
    default: return node
  }
}

async function code(node, { fail }) {
  const language = node.lang?.toLowerCase() ?? 'text'
  if (!Object.hasOwn(LANGUAGES, language)) {
    fail(node, `“${language}” is not a language this site can colour. Use one of: ${Object.keys(LANGUAGES).join(', ')}.`)
    return box('pre', '', [textNode(node.value)])
  }
  const address = language === 'http' && /^(GET|POST|PUT|PATCH|DELETE) (\S+)$/.exec(node.value.trim())
  if (address) return element('help-address', { method: address[1], url: address[2] })
  if (language === 'json' || language === 'jsonc') {
    wantsJson(node, language, fail)
    if (language === 'jsonc' && /^\s*\/\//m.test(node.value)) return explained(node)
  }

  const file = /(?:^|\s)title="([^"]*)"/.exec(node.meta ?? '')?.[1]
  const lines = (await highlight(node.value, language)).map((tokens, index) => {
    const indent = /^ */.exec(node.value.split('\n')[index] ?? '')[0].length
    // The indentation is set apart so a long line cannot wrap between it and the first word.
    let left = indent
    const words = tokens.map((part) => {
      const cut = Math.min(left, /^ */.exec(part.text)[0].length)
      left -= cut
      return { ...part, text: part.text.slice(cut) }
    }).filter((part) => part.text)
    const spaces = indent ? [box('span', 'in', [textNode(' '.repeat(indent))])] : []
    return element('span', { className: ['ln'], style: `--in:${indent}` }, [...spaces, ...words.map(token)])
  })
  return element('help-code', { label: LANGUAGES[language].label, raw: node.value, ...(file && { file }) }, lines)
}

const token = ({ text, kind }) => kind ? element('span', { className: [kind] }, [textNode(text)]) : textNode(text)

function wantsJson(node, language, fail) {
  try {
    JSON.parse(language === 'jsonc' ? node.value.replace(/^\s*\/\/.*$/gm, '') : node.value)
  } catch {
    fail(node, `This example is not valid JSON${language === 'jsonc' ? ' once the comments are gone' : ''}. Look for a missing or extra comma.`)
  }
}

/** An example answer with a “// …” line above the fields it explains. */
async function explained(node) {
  const rows = []
  let explanation = []
  for (const line of node.value.split('\n')) {
    const comment = /^\s*\/\/\s?(.*)$/.exec(line)
    if (comment) explanation.push(comment[1])
    else {
      rows.push({ line, explanation: explanation.join(' ') })
      explanation = []
    }
  }
  const json = rows.map((row) => row.line).join('\n')
  const colours = await highlight(json, 'json')
  const list = box('ul', 'anno', rows.map(({ line, explanation: meaning }, index) => {
    const spaces = /^ */.exec(line)[0].length
    const [first, ...rest] = colours[index] ?? []
    const tokens = first ? [{ ...first, text: first.text.trimStart() }, ...rest].filter((part) => part.text) : []
    return element('li', { style: `--i:${spaces / 2}`, ...(!meaning && { className: ['plain'] }) }, [
      box('code', '', tokens.map(token)),
      ...(meaning ? [box('span', 'ex', [textNode(meaning)])] : []),
    ])
  }))
  return element('help-explained', { raw: json }, [list])
}

/** A list where each item is a bold name with blocks under it: the same thing for several tools. */
function choices(list) {
  const named = (item) => item.children.length > 1 && item.children[0].type === 'paragraph'
    && item.children[0].children.length === 1 && item.children[0].children[0].type === 'strong'
  if (list.ordered || list.children.length < 2 || !list.children.every(named)) return null
  return element('help-choices', {}, list.children.map((item) =>
    element('help-choice', { label: plain(item.children[0]) }, item.children.slice(1))))
}

/** A list where each item starts with a status code: the first line shows, the rest folds away. */
function answers(list) {
  const status = (item) => {
    const first = item.children[0]?.type === 'paragraph' && item.children[0].children[0]
    return first?.type === 'inlineCode' && /^\d{3}$/.test(first.value) ? first.value : null
  }
  if (list.ordered || !list.children.every(status)) return null
  return box('div', 'folds answers', list.children.map((item) => {
    const [paragraph, ...blocks] = item.children
    const [first, rest] = splitAtLine(paragraph.children.slice(1))
    if (first[0]?.type === 'text') first[0] = textNode(first[0].value.trimStart())
    const code = status(item)
    const tone = code === '429' || code === '503' ? 'wait' : code < '400' ? 'ok' : 'bad'
    const row = [box('span', `code3 ${tone}`, [textNode(code)]), box('span', 'what', first)]
    const body = [...(rest.some((node) => node.type !== 'text' || node.value.trim()) ? [{ type: 'paragraph', children: rest }] : []), ...blocks]
    if (body.length && !first.some(holdsLink)) return box('details', 'f', [box('summary', '', row), box('div', 'body', body)])
    // A row with a link does not fold, so the link is not inside the fold's button.
    return box('div', 'f', [box('div', 'row', row), ...(body.length ? [box('div', 'body', body)] : [])])
  }))
}

function splitAtLine(nodes) {
  for (const [index, node] of nodes.entries()) {
    const at = node.type === 'text' ? node.value.indexOf('\n') : -1
    if (node.type === 'break') return [nodes.slice(0, index), nodes.slice(index + 1)]
    if (at >= 0) {
      return [[...nodes.slice(0, index), textNode(node.value.slice(0, at))], [textNode(node.value.slice(at + 1)), ...nodes.slice(index + 1)]]
    }
  }
  return [nodes, []]
}

function tasks(list) {
  const items = list.children.filter((item) => typeof item.checked === 'boolean')
  if (!items.length) return list
  for (const item of items) {
    const mark = element('span', { className: item.checked ? ['task', 'done'] : ['task'], role: 'img', ariaLabel: item.checked ? 'Done' : 'Not done' })
    if (item.children[0]?.type === 'paragraph') item.children[0].children.unshift(mark)
    else item.children.unshift(mark)
    item.checked = null
  }
  list.data = { hProperties: { className: ['tasks'] } }
  return list
}

function note(quote) {
  const paragraph = quote.children[0]
  const first = paragraph?.type === 'paragraph' ? paragraph.children[0] : null
  const match = first?.type === 'text' ? NOTE.exec(first.value) : null
  if (!match) return quote
  first.value = first.value.slice(match[0].length)
  const empty = !first.value && paragraph.children.length === 1
  return element('help-note', { kind: match[1].toLowerCase() }, empty ? quote.children.slice(1) : quote.children)
}

/** Two columns read as a name and its meaning. More are for comparing, so they keep their headings. */
function table(node) {
  const [head, ...rows] = node.children.map((row) => row.children.map((cell) => cell.children))
  if (head.length === 2) {
    return box('dl', 'pairs', rows.map(([name, meaning]) => box('div', '', [box('dt', '', name), box('dd', '', meaning ?? [])])))
  }
  const columns = head.map((cell) => cell.map(plain).join(''))
  const role = (tagName, name, children, properties = {}) => element(tagName, { role: name, ...properties }, children)
  return element('table', { className: ['cmp'], role: 'table' }, [
    role('thead', 'rowgroup', [role('tr', 'row', head.map((cell) => role('th', 'columnheader', cell, { scope: 'col' })))]),
    role('tbody', 'rowgroup', rows.map((row) => role('tr', 'row', columns.map((column, index) => index
      ? role('td', 'cell', [box('span', 'ch', [textNode(column)]), box('span', '', row[index] ?? [])])
      : role('th', 'rowheader', row[index] ?? [], { scope: 'row' }))))),
  ])
}

/** A picture on its own line, with the italic line under it as its caption. */
function picture(paragraph, context) {
  // The picture inside has already been turned into an element by the time its paragraph is seen.
  const [first, ...rest] = paragraph.children
  if (!first?.pictures) return null
  const caption = rest.filter((node) => !(node.type === 'text' && !node.value.trim()))
  if (caption.length > 1 || (caption.length && caption[0].type !== 'emphasis')) return null
  return box('figure', 'pic', [...first.pictures, ...(caption.length ? [box('figcaption', '', caption[0].children)] : [])])
}

/** The picture, and its “.dark” version when there is one, which the page shows in dark mode. */
function image(node, url, { exists, assets }) {
  const dark = url.replace(/(\.\w+)$/, '.dark$1')
  const paired = PICTURE.test(dark) && exists(dark)
  const img = (asset, className) => {
    if (!assets.includes(asset)) assets.push(asset)
    return element('img', { src: `help-asset:${assets.indexOf(asset)}`, alt: node.alt ?? '', ...(className && { className: [className] }) })
  }
  const pictures = paired ? [img(url, 'l'), img(dark, 'd')] : [img(url)]
  return { ...(paired ? box('span', '', pictures) : pictures[0]), pictures }
}

/** Drops the source positions and line breaks between blocks, which the browser never needs. */
function clean(node) {
  delete node.position
  delete node.data
  if (node.children) node.children = node.children.map(clean)
  return node
}

/** The same heading addresses GitHub makes, so one link works in both places. */
function slug(text, seen) {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
  const count = seen.get(base) ?? 0
  seen.set(base, count + 1)
  return count ? `${base}-${count}` : base
}

/** The word from the list that takes the fewest letter changes to reach. */
export function closest(word, options) {
  const distance = (a, b) => {
    let row = [...Array(b.length + 1).keys()]
    for (let i = 1; i <= a.length; i++) {
      const next = [i]
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      row = next
    }
    return row[b.length]
  }
  return options.toSorted((a, b) => distance(word, a) - distance(word, b))[0]
}
