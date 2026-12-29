import path from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'

const LIST = 'virtual:help-pages'
const PAGE = 'virtual:help-page'
const THAI_LIST = `${LIST}/th`
const THAI_PAGE = 'virtual:help-page-th'

/** A value written into generated code. `<`, `>` and the line separators are escaped on top of JSON. */
const literal = (value: unknown) =>
  JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

type Page = { route: string; title: string; menu: string; intro: string; file: string; tree: unknown; assets: string[] }
type Topic = { slug: string; name: string; pages: Page[] }

/**
 * Builds the Markdown in `dir` (docs/help, relative to the repository root) into pages the app can
 * import: `virtual:help-pages` lists them by topic, and each page is its own chunk. `virtual:help-pages/th`
 * does the same with docs/help-th laid over English, page by page, and is imported only when Thai is
 * active. A broken page stops the build; in `pnpm dev` the same message is shown on the page.
 */
export function helpPagesPlugin({ root, dir = 'docs/help', thaiDir = 'docs/help-th', testDir }: {
  root: string
  dir?: string
  thaiDir?: string
  testDir?: string
}) {
  const englishFolders = [dir, ...(testDir ? [testDir] : [])].map((folder) => path.resolve(root, folder))
  const thaiFolder = path.resolve(root, thaiDir)
  const folders = [...englishFolders, thaiFolder]

  async function read(fail: (message: string) => never) {
    const { readHelpSite, localizeTopics } = await import('../../scripts/help/site.mjs')
    const englishSites = await Promise.all(englishFolders.map((folder) => readHelpSite(folder, root)))
    const fallback = new Map(englishSites.flatMap((site) => [...site.index]))
    const thaiSite = await readHelpSite(thaiFolder, root, { fallback })
    const errors = [...englishSites.flatMap((site) => site.errors), ...thaiSite.errors]
    if (errors.length) fail(errors.map(({ file, line, message }) => `${file}:${line}\n  ${message}`).join('\n'))
    const englishTopics = englishSites.flatMap((site) => site.topics) as unknown as Topic[]
    const thaiTopics = localizeTopics(englishTopics, thaiSite.topics as unknown as Topic[])
    return { englishTopics, thaiTopics, thaiPages: thaiSite.pages as unknown as Page[] }
  }

  const listCode = (topics: Topic[], pageId: (route: string) => string) => {
    const entry = ({ route, title, menu, intro }: Page) =>
      `    { ...${literal({ route, title, menu, intro })}, load: () => import(${literal(pageId(route))}) },`
    const groups = topics.map(({ slug, name, pages }) =>
      `  { ...${literal({ slug, name })}, pages: [\n${pages.map(entry).join('\n')}\n  ] },`)
    return `export const helpTopics = [${groups.length ? `\n${groups.join('\n')}\n` : ''}]\n`
  }

  const pageCode = ({ title, file, tree, assets }: Page) => [
    ...assets.map((asset, index) => `import asset${index} from ${literal(asset.replaceAll('\\', '/'))}`),
    `export default { ...${literal({ title, file, tree })}, assets: [${assets.map((_, index) => `asset${index}`).join(', ')}] }`,
  ].join('\n')

  return {
    name: 'help-pages',
    resolveId(id: string) {
      return id === LIST || id === THAI_LIST || id.startsWith(`${PAGE}/`) || id.startsWith(`${THAI_PAGE}/`) ? `\0${id}` : null
    },
    async load(this: { error: (message: string) => never; addWatchFile: (file: string) => void }, id: string) {
      const known = [LIST, THAI_LIST].some((name) => id === `\0${name}`) ||
        id.startsWith(`\0${PAGE}/`) || id.startsWith(`\0${THAI_PAGE}/`)
      if (!known) return null
      const { englishTopics, thaiTopics, thaiPages } = await read((message) => this.error(message))
      if (id === `\0${LIST}`) return listCode(englishTopics, (route) => PAGE + route)
      if (id === `\0${THAI_LIST}`) {
        const translated = new Set(thaiPages.map(({ route }) => route))
        return listCode(thaiTopics, (route) => (translated.has(route) ? THAI_PAGE : PAGE) + route)
      }
      if (id.startsWith(`\0${THAI_PAGE}/`)) {
        const route = id.slice(`\0${THAI_PAGE}`.length)
        const page = thaiPages.find(({ route: pageRoute }) => pageRoute === route)
        if (!page) return this.error(`There is no Thai help page for ${route.slice(1)}.`)
        this.addWatchFile(path.resolve(root, page.file))
        return pageCode(page)
      }
      const route = id.slice(`\0${PAGE}`.length)
      const pages = englishTopics.flatMap((topic) => topic.pages)
      const page = pages.find(({ route: pageRoute }) => pageRoute === route)
      if (!page) return this.error(`There is no help page for ${route.slice(1)}.`)
      this.addWatchFile(path.resolve(root, page.file))
      return pageCode(page)
    },
    configureServer(server: ViteDevServer) {
      server.watcher.add(folders)
      // Any change can move the menu or a link, so every page module is rebuilt and the page reloads.
      const rebuild = (file: string) => {
        if (folders.every((folder) => path.relative(folder, file).startsWith('..'))) return
        for (const module of server.moduleGraph.idToModuleMap.values()) {
          if (module.id?.startsWith('\0virtual:help-page')) server.moduleGraph.invalidateModule(module)
        }
        server.ws.send({ type: 'full-reload' })
      }
      server.watcher.on('add', rebuild).on('change', rebuild).on('unlink', rebuild)
    },
  } satisfies Plugin
}
