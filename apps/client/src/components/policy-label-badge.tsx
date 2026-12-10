import { Badge } from '@/components/ui/badge'

const palettes = ['sage', 'blue', 'violet', 'amber', 'rose', 'teal'] as const

export function PolicyLabelBadge({ label, className }: { label: string; className?: string }) {
  const palette = labelPalette(label)
  return <Badge variant="outline" title={label} className={`policy-label-badge label-tone-${palette}${className ? ` ${className}` : ''}`}>{label}</Badge>
}

/** The quiet form for dense lists: neutral text, with the label's colour kept on a dot. */
export function PolicyLabelDot({ label }: { label: string }) {
  return <span className="library-label" data-tone={labelPalette(label)} title={label}><i aria-hidden="true" /><span>{label}</span></span>
}

function labelPalette(label: string) {
  return palettes[hashLabel(label) % palettes.length]
}

function hashLabel(value: string) {
  return [...value.toLocaleLowerCase()].reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 0)
}
