import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useBlocker } from 'react-router'
import { Lock } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { InfoTip } from '@/components/notification-settings/info-tip'
import { SaveBar } from '@/components/notification-settings/save-bar'
import { StatusLabel } from '@/components/status-label'
import '@/components/notification-settings/notification-settings.css'
import { eventCopy, eventFallback, roleOrder, ruleOrder } from '@/libs/notifications/copy'
import { isForbidden, useWorkspaceNotificationRules } from '@/libs/notifications/preferences-hooks'
import type { RuleRole, WorkspaceRule } from '@/libs/notifications/types'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionDescriptionText, sectionTitleText } from './sections'
import '@/components/settings/settings-button.css'

type Edit = { enabled?: boolean; roles?: RuleRole[] }
const sameRoles = (a: RuleRole[], b: RuleRole[]) => a.length === b.length && a.every((role) => b.includes(role))
const ruleIndex = (type: string) => {
  const index = ruleOrder.indexOf(type)
  return index === -1 ? ruleOrder.length : index
}
const byDesignOrder = (a: { type: string }, b: { type: string }) => ruleIndex(a.type) - ruleIndex(b.type)
const roleLabel = (role: RuleRole, t: TFunction<'settings'>) => (t as unknown as (key: string) => string)(`workspace.notificationsRules.roles.${role}.label`)
const roleTip = (role: RuleRole, t: TFunction<'settings'>) => (t as unknown as (key: string) => string)(`workspace.notificationsRules.roles.${role}.tip`)
const eventRuleCopy = (type: string, t: TFunction<'settings'>) => eventCopy[type]
  ? {
      label: (t as unknown as (key: string) => string)(`workspace.notificationsRules.events.${type}.label`),
      tip: (t as unknown as (key: string) => string)(`workspace.notificationsRules.events.${type}.tip`),
    }
  : eventFallback(type)

const lockReason = (allowedRoles: RuleRole[], t: TFunction<'settings'>) => {
  const labels = roleOrder.filter((role) => allowedRoles.includes(role)).map((role) => roleLabel(role, t))
  if (labels.length === 0) return t('workspace.notificationsRules.lockNone')
  if (labels.length === 1) return t('workspace.notificationsRules.lockOne', { role: labels[0] })
  const roles = t('workspace.notificationsRules.listAnd', { before: labels.slice(0, -1).join(', '), last: labels[labels.length - 1] })
  return t('workspace.notificationsRules.lockMany', { roles })
}

/** Workspace settings > Notifications: which events reach which roles. The Owner edits a draft and saves it in one request. */
export function NotificationsSection({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation('settings')
  const { query, save } = useWorkspaceNotificationRules(workspaceId)
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [attempted, setAttempted] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const setHasUnsavedChanges = useWorkspaceStore((state) => state.setHasUnsavedChanges)
  const data = query.data
  const forbidden = isForbidden(query.error)
  const canManage = Boolean(data?.canManage) && !forbidden

  // Without edit rights the screen shows exactly what the server holds; a leftover draft never shows through.
  const merged = (data?.rules ?? []).map((rule) => canManage ? { ...rule, ...edits[rule.type] } : rule)
  const ordered = [...merged].sort(byDesignOrder)
  const changed = canManage ? merged.filter((rule, index) => {
    const saved = data!.rules[index]
    return rule.enabled !== saved.enabled || !sameRoles(rule.roles, saved.roles)
  }) : []
  const dirty = changed.length > 0
  // An enabled event with nobody chosen cannot be saved; the message shows only once Save was tried.
  const invalid = new Set(merged.filter((rule) => rule.enabled && rule.roles.length === 0).map((rule) => rule.type))

  const blocker = useBlocker(dirty)
  useEffect(() => {
    setHasUnsavedChanges(dirty)
    return () => setHasUnsavedChanges(false)
  }, [dirty, setHasUnsavedChanges])

  function edit(type: string, patch: Edit) { setEdits((current) => ({ ...current, [type]: { ...current[type], ...patch } })) }
  function cancel() { setEdits({}); setAttempted(false); save.reset() }
  function submit() {
    if (!dirty || save.isPending) return
    setAttempted(true)
    const firstInvalid = ordered.find((rule) => invalid.has(rule.type))
    if (firstInvalid) {
      formRef.current?.querySelector<HTMLElement>(`[data-rule="${firstInvalid.type}"] input.nfs-role-input:not(:disabled)`)?.focus()
      return
    }
    save.mutate(changed.map(({ type, enabled, roles }) => ({ type, enabled, roles })), {
      onSuccess: () => { setEdits({}); setAttempted(false) },
      // Edit authority is gone: drop the draft so it cannot come back as a dirty form if rights return.
      onError: (error) => { if (isForbidden(error)) { setEdits({}); setAttempted(false) } },
    })
  }

  const header = <SettingsPageHeader title={sectionTitleText('notifications', t)} description={sectionDescriptionText('notifications', t)} />
  const retry = <button type="button" className="settings-button settings-button-secondary settings-button-sm" onClick={() => void query.refetch()}>{t('workspace.notificationsRules.retry')}</button>

  let body
  if (forbidden) body = <div className="nfs-state"><h2>{t('workspace.notificationsRules.permissionTitle')}</h2><p>{t('workspace.notificationsRules.permissionBody')}</p></div>
  else if (query.isPending) body = <div className="nfs-loading" aria-busy="true"><p>{t('workspace.notificationsRules.loading')}</p><div className="settings-skeleton" /><div className="settings-skeleton" /><div className="settings-skeleton" /></div>
  else if (query.isError || !data) body = <Alert variant="destructive" className="nfs-alert"><AlertTitle>{t('workspace.notificationsRules.loadErrorTitle')}</AlertTitle><AlertDescription>{t('workspace.notificationsRules.loadErrorBody')}</AlertDescription>{retry}</Alert>
  else if (data.rules.length === 0) body = <div className="nfs-state"><h2>{t('workspace.notificationsRules.emptyTitle')}</h2><p>{t('workspace.notificationsRules.emptyBody')}</p></div>
  else {
    const lost = save.isError && isForbidden(save.error)
    body = <form ref={formRef} noValidate onSubmit={(event) => { event.preventDefault(); submit() }}>
      {!canManage && <p className="nfs-note">{t('workspace.notificationsRules.ownerOnly')}</p>}
      {lost && <Alert variant="destructive" className="nfs-alert"><AlertTitle>{t('workspace.notificationsRules.lostTitle')}</AlertTitle><AlertDescription>{t('workspace.notificationsRules.lostBody')}</AlertDescription></Alert>}
      <div className="nfs-head" aria-hidden={false}>
        <span className="nfs-head-label">{t('workspace.notificationsRules.colEvent')}</span>
        <span className="nfs-head-label">{t('workspace.notificationsRules.colSend')}</span>
        {roleOrder.map((role) => <span key={role} className="nfs-head-role">{roleLabel(role, t)}<InfoTip name={t('workspace.notificationsRules.aboutRole', { role: roleLabel(role, t) })}>{roleTip(role, t)}</InfoTip></span>)}
      </div>
      <div className="nfs-rules">
        {ordered.map((rule) => <RuleRow key={rule.type} rule={rule} canManage={canManage} saving={save.isPending} showError={attempted && invalid.has(rule.type)} onChange={(patch) => edit(rule.type, patch)} />)}
      </div>
      {canManage && <SaveBar
        dirty={dirty}
        saving={save.isPending}
        saved={save.isSuccess}
        error={save.isError && !lost ? `${save.error.message || t('workspace.notificationsRules.somethingWrong')} ${t('workspace.notificationsRules.saveErrorTail')}` : undefined}
        onCancel={cancel}
        onRetry={submit}
      />}
    </form>
  }

  return <>
    {header}
    {body}
    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(open) => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{t('workspace.notificationsRules.discardTitle')}</AlertDialogTitle><AlertDialogDescription>{t('workspace.notificationsRules.discardBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('workspace.notificationsRules.keepEditing')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>{t('workspace.notificationsRules.discard')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function RuleRow({ rule, canManage, saving, showError, onChange }: { rule: WorkspaceRule; canManage: boolean; saving: boolean; showError: boolean; onChange: (patch: Edit) => void }) {
  const { t } = useTranslation('settings')
  const copy = eventRuleCopy(rule.type, t)
  const titleId = useId()
  const errorId = useId()
  const toggle = (role: RuleRole, checked: boolean) => onChange({ roles: roleOrder.filter((item) => (item === role ? checked : rule.roles.includes(item))) })
  return <div className="nfs-rule" role="group" aria-labelledby={titleId} data-rule={rule.type}>
    <div className="nfs-event"><span id={titleId}>{copy.label}</span>{copy.tip && <InfoTip name={t('workspace.notificationsRules.aboutEvent', { label: copy.label })}>{copy.tip}</InfoTip>}</div>
    {canManage ? <>
      <label className="nfs-send">
        <Switch aria-label={copy.label} checked={rule.enabled} disabled={saving} onCheckedChange={(enabled) => onChange({ enabled })} />
        <span className="nfs-send-word" aria-hidden="true">
          <StatusLabel kind={rule.enabled ? 'on' : 'off'}>{rule.enabled ? t('workspace.notificationsRules.on') : t('workspace.notificationsRules.off')}</StatusLabel>
        </span>
      </label>
      {roleOrder.map((role) => {
        const allowed = rule.allowedRoles.includes(role)
        const label = roleLabel(role, t)
        const input = <input type="checkbox" className="nfs-role-input" aria-label={t('workspace.notificationsRules.roleAria', { event: copy.label, role: label })} aria-invalid={showError && rule.enabled && rule.roles.length === 0 ? true : undefined} aria-describedby={showError ? errorId : undefined} checked={allowed && rule.roles.includes(role)} disabled={!allowed || !rule.enabled || saving} onChange={(event) => toggle(role, event.target.checked)} />
        if (!allowed) return <span key={role} className="nfs-role is-locked">
          {input}
          <span className="nfs-role-name">{label}</span>
          <RoleLockTip roleLabel={label} eventLabel={copy.label} reason={lockReason(rule.allowedRoles, t)} />
          <span className="settings-visually-hidden">{t('workspace.notificationsRules.notAvailable', { role: label })}</span>
        </span>
        return <label key={role} className="nfs-role">
          {input}
          <span className="nfs-role-name">{label}</span>
        </label>
      })}
      {showError && <p id={errorId} role="alert" className="nfs-rule-error">{t('workspace.notificationsRules.chooseRole')}</p>}
    </> : <p className="nfs-readonly">{rule.enabled && rule.roles.length ? t('workspace.notificationsRules.sentTo', { roles: rule.roles.map((role) => roleLabel(role, t)).join(', ') }) : t('workspace.notificationsRules.off')}</p>}
  </div>
}

/** A locked role explains in a short tooltip why it cannot receive this event. */
function RoleLockTip({ roleLabel, eventLabel, reason }: { roleLabel: string; eventLabel: string; reason: string }) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  return <TooltipProvider delay={200}>
    <Tooltip open={open} onOpenChange={(next, details) => {
      // A tap presses the trigger; that must open the tooltip, not close it again.
      if (!next && details?.reason === 'trigger-press') return
      setOpen(next)
    }}>
      <TooltipTrigger render={<button type="button" className="nfs-tip nfs-lock-tip" aria-label={t('workspace.notificationsRules.whyNot', { role: roleLabel, event: eventLabel })} aria-describedby={descriptionId} onClick={() => setOpen(true)} />}>
        <Lock aria-hidden="true" strokeWidth={1.75} />
      </TooltipTrigger>
      <span id={descriptionId} className="settings-visually-hidden">{reason}</span>
      <TooltipContent role="tooltip" side="top" className="nfs-tip-content">{reason}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}
