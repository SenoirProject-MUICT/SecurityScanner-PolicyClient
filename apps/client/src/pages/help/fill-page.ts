/** Stands for this server's address in a built page. The same character as SERVER in scripts/help/render.mjs. */
const SERVER = '\uE000'

export type PageNode = {
  type: string
  value?: string
  properties?: Record<string, unknown>
  children?: PageNode[]
}

/** Puts this server's address and the picture files into a built page, so copied text carries them too. */
export function fillPage(node: PageNode, server: string, assets: string[]): PageNode {
  const fill = (text: string) => text
    .replace(/^help-asset:(\d+)$/, (_, index) => assets[Number(index)])
    // A link's address is percent-encoded on the way through.
    .replaceAll('%EE%80%80', server)
    .replaceAll(SERVER, server)
  return {
    ...node,
    ...(node.value !== undefined && { value: fill(node.value) }),
    ...(node.properties && {
      properties: Object.fromEntries(Object.entries(node.properties).map(([name, value]) => [name, typeof value === 'string' ? fill(value) : value])),
    }),
    ...(node.children && { children: node.children.map((child) => fillPage(child, server, assets)) }),
  }
}
