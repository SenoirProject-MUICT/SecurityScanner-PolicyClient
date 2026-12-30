import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ArrowLeft, ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { canViewWorkspaceSettings } from '@/libs/workspaces/permissions'
import { AnnouncementsSection } from './announcements-section'
import { ApprovalsSection } from './approvals-section'
import { DangerSection } from './danger-section'
import { GeneralSection } from './general-section'
import { IntegrationsSection } from './integrations-section'
import { MembersSection } from './members/members-section'
import { NotificationsSection } from './notifications-section'
import { WorkspaceSecuritySection } from './security-section'
import { TrainingRetentionSection } from './training-retention-section'
import { SettingsNav } from './settings-nav'
import { SettingsPageHeader } from './settings-page-header'
import { isOpenableSection, sectionDescriptionText, sectionTitleText, type SectionId } from './sections'
import './page.css'
import { displayWorkspaceName } from '@/libs/workspaces'

/** One settings area for the workspace. The open section lives in `?section=`, so reload, Back and shared links all land on it. */
export function WorkspaceManagementPage() {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const isPhone = useIsMobile()
  const [params, setParams] = useSearchParams()
  const { workspaces, selectedWorkspaceId } = useWorkspaces()
  const workspace = workspaces.find((item) => item.id === selectedWorkspaceId)
  // The route guard keeps everyone else out; this keeps the page honest through any refetch.
  const isAdmin = canViewWorkspaceSettings(workspace?.role)
  // ?section=members&invite=1 opens the invite dialog once for the owner; the flag is dropped below so Back does not reopen it.
  const [inviteOpen, setInviteOpen] = useState(() => params.get('invite') === '1' && params.get('section') === 'members' && isAdmin)

  const raw = params.get('section')
  const valid = isOpenableSection(raw, isAdmin)
  // Desktop always shows a section (General by default); a phone with no section shows the list.
  const section: SectionId | null = valid ? raw : isPhone ? null : 'general'

  // An unknown, disabled or not-permitted section is replaced, so Back never lands on it.
  useEffect(() => {
    if (!workspace || raw === null || valid) return
    const next = new URLSearchParams(params)
    if (isPhone) next.delete('section'); else next.set('section', 'general')
    setParams(next, { replace: true })
  }, [workspace, raw, valid, isPhone, params, setParams])

  useEffect(() => {
    if (params.get('invite') !== '1') return
    const next = new URLSearchParams(params)
    next.delete('invite')
    setParams(next, { replace: true })
  }, [params, setParams])

  // Opening a section moves focus to its heading, so a screen reader hears where it landed.
  const previous = useRef(section)
  useEffect(() => {
    if (previous.current === section) return
    previous.current = section
    document.querySelector<HTMLElement>('[data-settings-heading]')?.focus()
  }, [section])

  useEffect(() => {
    if (!workspace || !section) return
    const previousTitle = document.title
    document.title = `${sectionTitleText(section, t)} · ${t('workspace.settings')} · ${displayWorkspaceName(workspace.name)} · Zentra`
    return () => { document.title = previousTitle }
  }, [workspace, section, t])

  if (!workspace) return <div className="settings-page ws-page">
    <SettingsPageHeader title={t('workspace.unavailableTitle')} description={t('workspace.unavailableDesc')} />
    <Button variant="outline" onClick={() => navigate('/', { replace: true })}><ArrowLeft data-icon="inline-start" />{t('workspace.chooseWorkspace')}</Button>
  </div>

  const listView = isPhone && section === null
  return <div className={`ws-page${listView ? ' is-list' : ''}`}>
    {isAdmin && (!isPhone || listView) && <div className="ws-nav-column">
      {listView && <div className="ws-list-head"><h1 tabIndex={-1} data-settings-heading>{t('workspace.settings')}</h1><p title={displayWorkspaceName(workspace.name)}>{displayWorkspaceName(workspace.name)}</p></div>}
      <SettingsNav current={section} canAdminister={isAdmin} phone={isPhone} />
    </div>}
    {!listView && <div className="ws-content" key={section ?? 'general'}>
      {isPhone && isAdmin && <Link to={{ search: '' }} className="ws-back"><ChevronLeft aria-hidden="true" />{t('workspace.settings')}</Link>}
      {section === 'general' && <GeneralSection key={workspace.id} workspace={workspace} canEdit={isAdmin} />}
      {section === 'members' && <MembersSection inviteOpen={inviteOpen} onInviteOpenChange={setInviteOpen} />}
      {section === 'security' && isAdmin && <WorkspaceSecuritySection key={workspace.id} workspace={workspace} />}
      {section === 'policy-review' && <ApprovalsSection key={workspace.id} />}
      {section === 'integrations' && <IntegrationsSection key={workspace.id} />}
      {section === 'announcements' && isAdmin && <AnnouncementsSection key={workspace.id} workspaceId={workspace.id} />}
      {section === 'notifications' && <NotificationsSection key={workspace.id} workspaceId={workspace.id} />}
      {section === 'training-data' && <TrainingRetentionSection key={workspace.id} workspaceId={workspace.id} canEdit={isAdmin} />}
      {section === 'danger' && isAdmin && <>
        <SettingsPageHeader title={sectionTitleText('danger', t)} description={sectionDescriptionText('danger', t)} />
        <DangerSection workspace={workspace} />
      </>}
    </div>}
  </div>
}
