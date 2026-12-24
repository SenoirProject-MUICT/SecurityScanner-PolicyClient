import path from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'

const LIST = 'virtual:help-pages'
const PAGE = 'virtual:help-page'

/** A value written into generated code. `<`, `>` and the line separators are escaped on top of JSON. */
const literal = (value: unknown) =>
  JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

/**
 * Builds the Markdown in `dir` (docs/help, relative to the repository root) into pages the app can
 * import: `virtual:help-pages` lists them by topic, and each page is its own chunk. A broken page stops the
 * build; in `pnpm dev` the same message is shown on the page.
 */
export function helpPagesPlugin({ root, dir = 'docs/help', testDir }: { root: string; dir?: string; testDir?: string }) {
  const folders = [dir, ...(testDir ? [testDir] : [])].map((folder) => path.resolve(root, folder))

  async function read(fail: (message: string) => never) {
    const { readHelpSite } = await import('../../scripts/help/site.mjs')
    const sites = await Promise.all(folders.map((folder) => readHelpSite(folder, root)))
    const errors = sites.flatMap((site) => site.errors)
    if (errors.length) fail(errors.map(({ file, line, message }) => `${file}:${line}\n  ${message}`).join('\n'))
    return sites.flatMap((site) => site.topics)
  }

  return {
    name: 'help-pages',
    resolveId(id: string) {
      return id === LIST || id.startsWith(`${PAGE}/`) ? `\0${id}` : null
    },
    async load(this: { error: (message: string) => never; addWatchFile: (file: string) => void }, id: string) {
      if (!id.startsWith(`\0${LIST}`) && !id.startsWith(`\0${PAGE}/`)) return null
      const topics = await read((message) => this.error(message))
      const pages = topics.flatMap((topic) => topic.pages)
      if (id === `\0${LIST}`) {
        const entry = ({ route, title, menu, intro }: (typeof pages)[number]) =>
          `    { ...${literal({ route, title, menu, intro })}, load: () => import(${literal(PAGE + route)}) },`
        const groups = topics.map(({ slug, name, pages }) =>
          `  { ...${literal({ slug, name })}, pages: [\n${pages.map(entry).join('\n')}\n  ] },`)
        return `export const helpTopics = [${groups.length ? `\n${groups.join('\n')}\n` : ''}]\n`
      }
      const page = pages.find(({ route }) => `\0${PAGE}${route}` === id)
      if (!page) return this.error(`There is no help page for ${id.slice(PAGE.length + 1)}.`)
      this.addWatchFile(path.resolve(root, page.file))
      const { title, file, tree, assets } = page
      return [
        ...assets.map((asset, index) => `import asset${index} from ${literal(asset.replaceAll('\\', '/'))}`),
        `export default { ...${literal({ title, file, tree })}, assets: [${assets.map((_, index) => `asset${index}`).join(', ')}] }`,
      ].join('\n')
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
