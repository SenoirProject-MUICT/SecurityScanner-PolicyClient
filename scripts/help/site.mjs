// Reads a docs/help folder into its pages: a folder is a topic, a file is a page.
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { renderPage, routeOf, SERVER } from './render.mjs'

export { SERVER }

const NAME = /^[a-z0-9-]+$/

/** `repository` is what file names in messages are relative to; docs/help sits two folders inside it. */
export async function readHelpSite(dir, repository = path.resolve(dir, '../..')) {
  const site = { topics: [], pages: [], errors: [] }
  if (!existsSync(dir)) return site
  const fail = (file, message) => site.errors.push({ file: path.relative(repository, file), line: 1, message })
  const entries = async (folder) => (await readdir(folder, { withFileTypes: true })).toSorted((a, b) => a.name.localeCompare(b.name))

  for (const folder of await entries(dir)) {
    // The README at the top is for writers on GitHub, not a page.
    if (!folder.isDirectory()) {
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
  site.topics.sort((a, b) => compare(a.order, b.order) || a.name.localeCompare(b.name))
  site.pages = site.topics.flatMap((topic) => topic.pages)
  return site
}

const textOf = (node) => node.value ?? (node.children ?? []).map(textOf).join('')

/** The paragraph under the title, as plain text for the contents page. */
function introOf(tree) {
  const intro = tree.children.find((node) => [node.properties?.className ?? []].flat().includes('intro'))
  return intro ? textOf(intro).replace(/\s+/g, ' ').trim() : ''
}

const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1
