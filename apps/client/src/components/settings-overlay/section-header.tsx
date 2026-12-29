import { useTranslation } from 'react-i18next'
import { sectionDescription, sectionLabel, type SectionDef } from './sections'

export function SectionHeader({ section }: { section: SectionDef }) {
  const { t } = useTranslation('settings')
  return <header className="so-section-head">
    <h2 id={`so-heading-${section.id}`} tabIndex={-1}>{sectionLabel(section, t)}</h2>
    <p>{sectionDescription(section, t)}</p>
  </header>
}
