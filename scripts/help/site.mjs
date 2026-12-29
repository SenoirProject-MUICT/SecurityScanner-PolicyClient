// Reads a docs/help folder into its pages: a folder is a topic, a file is a page.
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { closest, keyErrors, KEYS, renderPage, routeOf, SERVER } from './render.mjs'

export { SERVER }

const NAME = /^[a-z0-9-]+$/

/**
 * `repository` is what file names in messages are relative to; docs/help sits two folders inside it.
 * `fallback` is the index of another site whose pages a link may point at (Thai linking to English).
 */
export async function readHelpSite(dir, repository = path.resolve(dir, '../..'), { fallback } = {}) {
  const site = { topics: [], pages: [], errors: [], index: new Map() }
  if (!existsSync(dir)) return site
  const fail = (file, message) => site.errors.push({ file: path.relative(repository, file), line: 1, message })
  // Each page by its path inside docs/help, for checking the links between them.
  const read = new Map()
  const entries = async (folder) => (await readdir(folder, { withFileTypes: true })).toSorted((a, b) => a.name.localeCompare(b.name))

  for (const folder of await entries(dir)) {
    // The README at the top is for writers on GitHub, not a page.
    if (!folder.isDirectory()) {
      const top = path.join(dir, folder.name)
      if (folder.name === 'README.md') site.errors.push(...keyErrors(await readFile(top, 'utf8'), path.relative(repository, top).replaceAll('\\', '/')))
      if (folder.name.endsWith('.md') && folder.name !== 'README.md') fail(path.join(dir, folder.name), 'Put this page in a topic folder.')
      continue
    }
    const topicDir = path.join(dir, folder.name)
    const pages = []
    let topic = { slug: folder.name, name: folder.name[0].toUpperCase() + folder.name.slice(1), order: Infinity }
    for (const entry of await entries(topicDir)) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const source = path.join(topicDir, entry.name)
      const first = entry.name === 'README.md'
      if (!NAME.test(folder.name) || (!first && !NAME.test(entry.name.slice(0, -3)))) {
        fail(source, 'A folder or file name becomes the address. Use small letters, numbers and hyphens.')
        continue
      }
      const file = path.relative(repository, source).replaceAll('\\', '/')
      const page = await renderPage({ source: await readFile(source, 'utf8'), file, exists: (asset) => existsSync(path.join(topicDir, asset)) })
      site.errors.push(...page.errors)
      read.set(`${folder.name}/${entry.name}`, { file, links: page.links, anchors: page.anchors })
      if (first) topic = { ...topic, name: page.meta.topic ?? topic.name, order: page.meta.order ?? topic.order }
      pages.push({
        route: routeOf(`${folder.name}/${entry.name}`),
        file,
        title: page.title,
        menu: page.meta.menu ?? page.title,
        intro: introOf(page.tree),
        order: first ? -Infinity : page.meta.order ?? Infinity,
        app: page.meta.app ?? false,
        tree: page.tree,
        assets: page.assets.map((asset) => path.join(topicDir, asset)),
      })
    }
    if (pages.length) site.topics.push({ ...topic, pages: pages.toSorted((a, b) => compare(a.order, b.order) || a.title.localeCompare(b.title)) })
  }
  checkLinks(read, site.errors, fallback)
  // Messages repeat words from the page, so they are kept to one line and never show a key.
  site.errors = site.errors
    .map((error) => ({ ...error, message: error.message.replace(KEYS, '(a key)').replace(/[\u0000-\u001f\u2028\u2029]+/g, ' ') }))
    .toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  site.topics.sort((a, b) => compare(a.order, b.order) || a.name.localeCompare(b.name))
  site.pages = site.topics.flatMap((topic) => topic.pages)
  site.index = read
  return site
}

/**
 * Puts translated pages over the English ones. English decides the topics, their order and the
 * fallback, so a page with no translation keeps its English entry and file instead of going missing.
 */
export function localizeTopics(english, thai) {
  const translated = new Map(thai.flatMap((topic) => topic.pages.map((page) => [page.route, page])))
  return english.map((topic) => {
    const translatedTopic = thai.find(({ slug }) => slug === topic.slug)
    return {
      ...topic,
      ...(translatedTopic ? { name: translatedTopic.name } : {}),
      pages: topic.pages.map((page) => translated.get(page.route) ?? page),
    }
  })
}

const textOf = (node) => node.value ?? (node.children ?? []).map(textOf).join('')

/** The paragraph under the title, as plain text for the contents page. */
function introOf(tree) {
  const intro = tree.children.find((node) => [node.properties?.className ?? []].flat().includes('intro'))
  return intro ? textOf(intro).replace(/\s+/g, ' ').trim() : ''
}

/** Every link to a page or a heading must arrive somewhere, here or in the fallback site. */
function checkLinks(read, errors, fallback) {
  const pages = fallback ? new Map([...fallback, ...read]) : read
  for (const [name, { file, links }] of read) {
    for (const { line, written, target = name, anchor } of links) {
      const fail = (message) => errors.push({ file, line, message })
      const page = pages.get(target)
      if (!page) fail(missingPage(pages, written, target))
      else if (anchor && !page.anchors.includes(anchor)) {
        const hint = page.anchors.length ? `Closest: #${closest(anchor, page.anchors)}.` : 'That page has no headings to link to.'
        fail(`There is no heading “#${anchor}” in ${written ?? path.posix.basename(name)}. ${hint}`)
      }
    }
  }
}

function missingPage(pages, written, target) {
  // Above docs/help, or a file at its top such as the writers’ guide.
  if (target.startsWith('..') || !target.includes('/')) return `This link goes to “${written}”, which is not a help page.`
  const folder = path.posix.dirname(target)
  const files = [...pages.keys()].filter((name) => path.posix.dirname(name) === folder).map((name) => path.posix.basename(name)).toSorted()
  const here = files.length ? `Files here: ${files.join(', ')}` : `Topic folders: ${[...new Set([...pages.keys()].map((name) => path.posix.dirname(name)))].join(', ')}`
  return `This link goes to “${written}”, which does not exist. ${here}.`
}

const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1
