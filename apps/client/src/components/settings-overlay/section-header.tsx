import type { SectionDef } from './sections'

export function SectionHeader({ section }: { section: SectionDef }) {
  return <header className="so-section-head">
    <h2 id={`so-heading-${section.id}`} tabIndex={-1}>{section.label}</h2>
    <p>{section.description}</p>
  </header>
}
