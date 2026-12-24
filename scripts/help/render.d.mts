export type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}
export type HelpError = { file: string; line: number; message: string }
export type Link = { line: number; written?: string; target?: string; anchor?: string }
export type Meta = { menu?: string; order?: number; topic?: string; app?: boolean }

export const SERVER: string
export function routeOf(relative: string): string
export function renderPage(page: { source: string; file: string; exists: (asset: string) => boolean }):
  Promise<{ meta: Meta; title: string; tree: Node; assets: string[]; links: Link[]; anchors: string[]; errors: HelpError[] }>
