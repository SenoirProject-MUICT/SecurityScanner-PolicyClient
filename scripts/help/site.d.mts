import type { HelpError, Node } from './render.mjs'

export { SERVER } from './render.mjs'
export type SitePage = {
  route: string
  file: string
  title: string
  menu: string
  order: number
  app: boolean
  tree: Node
  /** Full paths of the pictures, in the order the tree numbers them. */
  assets: string[]
}
export type Topic = { slug: string; name: string; order: number; pages: SitePage[] }

export function readHelpSite(dir: string, repository?: string): Promise<{ topics: Topic[]; pages: SitePage[]; errors: HelpError[] }>
