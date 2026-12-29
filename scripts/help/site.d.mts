import type { HelpError, Link, Node } from './render.mjs'

export { SERVER } from './render.mjs'
export type SitePage = {
  route: string
  file: string
  title: string
  menu: string
  /** The paragraph under the title, as plain text. */
  intro: string
  order: number
  app: boolean
  tree: Node
  /** Full paths of the pictures, in the order the tree numbers them. */
  assets: string[]
}
export type Topic = { slug: string; name: string; order: number; pages: SitePage[] }
export type SiteIndex = Map<string, { file: string; links: Link[]; anchors: string[] }>
export type HelpSite = { topics: Topic[]; pages: SitePage[]; errors: HelpError[]; index: SiteIndex }

export function readHelpSite(dir: string, repository?: string, options?: { fallback?: SiteIndex }): Promise<HelpSite>
export function localizeTopics<TPage extends { route: string }, TTopic extends { slug: string; name: string; pages: TPage[] }>(
  english: TTopic[],
  thai: TTopic[],
): TTopic[]
