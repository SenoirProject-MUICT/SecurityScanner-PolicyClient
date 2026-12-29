import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import { ChevronRight } from 'lucide-react'
import { administrationGroup, subsectionLabelText, sectionLabelText, workspaceGroup, type SectionDefinition, type SectionId } from './sections'

type SettingsNavProps = {
  current: SectionId | null
  canAdminister: boolean
  phone: boolean
}

/** The section menu: links, so a section can be opened in a new tab or copied. */
export function SettingsNav({ current, canAdminister, phone }: SettingsNavProps) {
  const { t } = useTranslation('settings')
  return <nav className="ws-nav" aria-label={t('workspace.nav.label')}>
    <span id="ws-nav-soon-note" className="settings-visually-hidden">{t('workspace.nav.coming')}</span>
    <NavGroup id="ws-nav-workspace" label={t('workspace.nav.workspace')} items={workspaceGroup} current={current} phone={phone} />
    {canAdminister && <NavGroup id="ws-nav-admin" label={t('workspace.nav.administration')} items={administrationGroup} current={current} phone={phone} />}
  </nav>
}

function NavGroup({ id, label, items, current, phone }: { id: string; label: string; items: SectionDefinition[]; current: SectionId | null; phone: boolean }) {
  return <div className="ws-nav-group">
    <p id={id} className="ws-nav-label">{label}</p>
    <ul aria-labelledby={id}>
      {items.map((item) => <li key={item.id}><NavItem item={item} active={current === item.id} phone={phone} /></li>)}
    </ul>
  </div>
}

function NavItem({ item, active, phone }: { item: SectionDefinition; active: boolean; phone: boolean }) {
  const { t } = useTranslation('settings')
  const Icon = item.icon
  const content = <><Icon aria-hidden="true" /><span>{sectionLabelText(item.id, t)}</span></>
  if (item.soon) {
    return <>
      <span className="ws-nav-item is-soon" role="link" aria-disabled="true" tabIndex={0} aria-describedby="ws-nav-soon-note" title={t('workspace.nav.coming')}>{content}<small>{t('workspace.nav.soon')}</small></span>
    </>
  }
  const to = `?section=${item.id}`
  return <>
    <Link to={to} className={`ws-nav-item${active ? ' is-active' : ''}${item.id === 'danger' ? ' is-danger' : ''}`} aria-current={active ? 'page' : undefined}>
      {content}{phone && <ChevronRight className="ws-nav-chevron" aria-hidden="true" />}
    </Link>
    {!phone && active && item.subsections && <SubNav item={item} />}
  </>
}

/** Anchors inside the open section. The one in view is marked as the current location. */
function SubNav({ item }: { item: SectionDefinition }) {
  const { t } = useTranslation('settings')
  const location = useLocation()
  const [inView, setInView] = useState(item.subsections?.[0]?.id ?? '')
  useEffect(() => {
    const ids = item.subsections?.map((sub) => sub.id) ?? []
    const targets = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => Boolean(el))
    if (!targets.length || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
      if (visible) setInView(visible.target.id)
    }, { rootMargin: '0px 0px -70% 0px' })
    targets.forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [item, location.search])

  return <ul className="ws-subnav" aria-label={t('workspace.nav.subnav', { label: sectionLabelText(item.id, t) })}>
    {item.subsections?.map((sub) => <li key={sub.id}>
      <a href={`#${sub.id}`} className={inView === sub.id ? 'is-in-view' : undefined} aria-current={inView === sub.id ? 'location' : undefined} onClick={(event) => {
        event.preventDefault()
        const target = document.getElementById(sub.id)
        if (!target) return
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
        window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}#${sub.id}`)
        target.focus({ preventScroll: true })
        setInView(sub.id)
      }}>{subsectionLabelText(sub.id, t)}</a>
    </li>)}
  </ul>
}
