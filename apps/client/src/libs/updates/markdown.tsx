import type { ReactNode } from 'react'

/*
 * Renders the markdown found in release descriptions: headings, lists, paragraphs, code, bold,
 * italics and links. It only ever creates React elements, so text from a release cannot become
 * HTML or script. Anything else is shown as the text it is.
 */

// Code first, so nothing inside it is read as markdown. Images become links.
const inline = /(`[^`\n]+`)|!?\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([^\n]+?)\*\*|(?<![\w*])\*([^*\s][^*\n]*)\*(?![\w*])|(https?:\/\/[^\s<>()]*[^\s<>().,:;!?'"])/g

function link(href: string, children: ReactNode, key: number) {
  // Only web addresses: a javascript: or data: link stays plain text.
  if (!/^https?:\/\//i.test(href)) return <span key={key}>{children}</span>
  return <a key={key} href={href} target="_blank" rel="noopener noreferrer">{children}</a>
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  let end = 0
  for (const match of text.matchAll(inline)) {
    const [whole, code, label, href, bold, italic, url] = match
    if (match.index > end) parts.push(text.slice(end, match.index))
    const key = match.index
    if (code) parts.push(<code key={key}>{code.slice(1, -1)}</code>)
    else if (href !== undefined) parts.push(link(href, label || href, key))
    else if (bold) parts.push(<strong key={key}>{renderInline(bold)}</strong>)
    else if (italic) parts.push(<em key={key}>{renderInline(italic)}</em>)
    else parts.push(link(url, url, key))
    end = match.index + whole.length
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

export function Markdown({ source }: { source: string }) {
  const blocks: ReactNode[] = []
  let paragraph: string[] = []
  let items: string[] = []
  let ordered = false
  let code: string[] | null = null

  const flush = () => {
    if (paragraph.length) blocks.push(<p key={blocks.length}>{renderInline(paragraph.join(' '))}</p>)
    if (items.length) {
      const List = ordered ? 'ol' : 'ul'
      blocks.push(<List key={blocks.length}>{items.map((item, index) => <li key={index}>{renderInline(item)}</li>)}</List>)
    }
    paragraph = []
    items = []
  }

  // Comments are how the release template leaves hints for maintainers.
  for (const line of source.replace(/<!--[\s\S]*?(-->|$)/g, '').split(/\r?\n/)) {
    if (line.trim().startsWith('```')) {
      if (code) {
        blocks.push(<pre key={blocks.length}><code>{code.join('\n')}</code></pre>)
        code = null
      } else {
        flush()
        code = []
      }
      continue
    }
    if (code) { code.push(line); continue }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    const item = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      const Heading = heading[1].length < 3 ? 'h4' : 'h5'
      blocks.push(<Heading key={blocks.length}>{renderInline(heading[2])}</Heading>)
    } else if (item) {
      if (paragraph.length || (items.length && ordered === Boolean(item[1]))) flush()
      ordered = !item[1]
      items.push(item[2])
    } else if (!line.trim()) flush()
    else if (items.length && /^\s+/.test(line)) items[items.length - 1] += ` ${line.trim()}`
    else {
      if (items.length) flush()
      paragraph.push(line.trim())
    }
  }
  if (code) blocks.push(<pre key={blocks.length}><code>{(code as string[]).join('\n')}</code></pre>)
  flush()
  return <div className="release-markdown">{blocks}</div>
}
