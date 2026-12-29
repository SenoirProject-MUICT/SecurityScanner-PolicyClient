import { useEffect, useId, useRef, useState } from 'react'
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
import { eventCopy, eventFallback, roleCopy, roleOrder, ruleOrder } from '@/libs/notifications/copy'
import { isForbidden, useWorkspaceNotificationRules } from '@/libs/notifications/preferences-hooks'
import type { RuleRole, WorkspaceRule } from '@/libs/notifications/types'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionTitles } from './sections'
import '@/components/settings/settings-button.css'

type Edit = { enabled?: boolean; roles?: RuleRole[] }
const sameRoles = (a: RuleRole[], b: RuleRole[]) => a.length === b.length && a.every((role) => b.includes(role))
const ruleIndex = (type: string) => {
  const index = ruleOrder.indexOf(type)
  return index === -1 ? ruleOrder.length : index
}
const byDesignOrder = (a: { type: string }, b: { type: string }) => ruleIndex(a.type) - ruleIndex(b.type)
const lockReason = (allowedRoles: RuleRole[]) => {
  const labels = roleOrder.filter((role) => allowedRoles.includes(role)).map((role) => roleCopy[role].label)
  if (labels.length === 0) return 'No one can get this notification.'
  if (labels.length === 1) return `Only the ${labels[0]} can get this notification.`
  return `Only the ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]} can get this notification.`
}

/** Workspace settings > Notifications: which events reach which roles. The Owner edits a draft and saves it in one request. */
export function NotificationsSection({ workspaceId }: { workspaceId: string }) {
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

  const header = <SettingsPageHeader title={sectionTitles.notifications.title} description={sectionTitles.notifications.description} />
  const retry = <button type="button" className="settings-button settings-button-secondary settings-button-sm" onClick={() => void query.refetch()}>Retry</button>

  let body
  if (forbidden) body = <div className="nfs-state"><h2>You don’t have permission to see these settings</h2><p>Ask the workspace Owner if you need to know who receives which notifications.</p></div>
  else if (query.isPending) body = <div className="nfs-loading" aria-busy="true"><p>Loading notification rules…</p><div className="settings-skeleton" /><div className="settings-skeleton" /><div className="settings-skeleton" /></div>
  else if (query.isError || !data) body = <Alert variant="destructive" className="nfs-alert"><AlertTitle>Couldn’t load the notification rules</AlertTitle><AlertDescription>Check your connection and try again. Nothing was changed.</AlertDescription>{retry}</Alert>
  else if (data.rules.length === 0) body = <div className="nfs-state"><h2>No notification events to configure yet</h2><p>When Zentra adds events for workspaces, they will appear here for you to choose who receives them.</p></div>
  else {
    const lost = save.isError && isForbidden(save.error)
    body = <form ref={formRef} noValidate onSubmit={(event) => { event.preventDefault(); submit() }}>
      {!canManage && <p className="nfs-note">Only the workspace Owner can change these rules.</p>}
      {lost && <Alert variant="destructive" className="nfs-alert"><AlertTitle>You can no longer change these rules</AlertTitle><AlertDescription>Your role changed, so your edits were discarded. Showing the current rules.</AlertDescription></Alert>}
      <div className="nfs-head" aria-hidden={false}>
        <span className="nfs-head-label">Event</span>
        <span className="nfs-head-label">Send</span>
        {roleOrder.map((role) => <span key={role} className="nfs-head-role">{roleCopy[role].label}<InfoTip name={`About the ${roleCopy[role].label} role`}>{roleCopy[role].tip}</InfoTip></span>)}
      </div>
      <div className="nfs-rules">
        {ordered.map((rule) => <RuleRow key={rule.type} rule={rule} canManage={canManage} saving={save.isPending} showError={attempted && invalid.has(rule.type)} onChange={(patch) => edit(rule.type, patch)} />)}
      </div>
      {canManage && <SaveBar
        dirty={dirty}
        saving={save.isPending}
        saved={save.isSuccess}
        error={save.isError && !lost ? `${save.error.message || 'Something went wrong.'} Your changes are still here.` : undefined}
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
        <AlertDialogHeader><AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle><AlertDialogDescription>Your notification rule changes haven’t been saved.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function RuleRow({ rule, canManage, saving, showError, onChange }: { rule: WorkspaceRule; canManage: boolean; saving: boolean; showError: boolean; onChange: (patch: Edit) => void }) {
  const copy = eventCopy[rule.type] ?? eventFallback(rule.type)
  const titleId = useId()
  const errorId = useId()
  const toggle = (role: RuleRole, checked: boolean) => onChange({ roles: roleOrder.filter((item) => (item === role ? checked : rule.roles.includes(item))) })
  return <div className="nfs-rule" role="group" aria-labelledby={titleId} data-rule={rule.type}>
    <div className="nfs-event"><span id={titleId}>{copy.label}</span>{copy.tip && <InfoTip name={`About ${copy.label}`}>{copy.tip}</InfoTip>}</div>
    {canManage ? <>
      <label className="nfs-send">
        <Switch aria-label={copy.label} checked={rule.enabled} disabled={saving} onCheckedChange={(enabled) => onChange({ enabled })} />
        <span className="nfs-send-word" aria-hidden="true">
          <StatusLabel kind={rule.enabled ? 'on' : 'off'}>{rule.enabled ? 'On' : 'Off'}</StatusLabel>
        </span>
      </label>
      {roleOrder.map((role) => {
        const allowed = rule.allowedRoles.includes(role)
        const label = roleCopy[role].label
        const input = <input type="checkbox" className="nfs-role-input" aria-label={`${copy.label}: ${label}`} aria-invalid={showError && rule.enabled && rule.roles.length === 0 ? true : undefined} aria-describedby={showError ? errorId : undefined} checked={allowed && rule.roles.includes(role)} disabled={!allowed || !rule.enabled || saving} onChange={(event) => toggle(role, event.target.checked)} />
        if (!allowed) return <span key={role} className="nfs-role is-locked">
          {input}
          <span className="nfs-role-name">{label}</span>
          <RoleLockTip roleLabel={label} eventLabel={copy.label} reason={lockReason(rule.allowedRoles)} />
          <span className="settings-visually-hidden">Not available for {label}</span>
        </span>
        return <label key={role} className="nfs-role">
          {input}
          <span className="nfs-role-name">{label}</span>
        </label>
      })}
      {showError && <p id={errorId} role="alert" className="nfs-rule-error">Choose at least one role, or turn this event off.</p>}
    </> : <p className="nfs-readonly">{rule.enabled && rule.roles.length ? `Sent to ${rule.roles.map((role) => roleCopy[role].label).join(', ')}` : 'Off'}</p>}
  </div>
}

/** A locked role explains in a short tooltip why it cannot receive this event. */
function RoleLockTip({ roleLabel, eventLabel, reason }: { roleLabel: string; eventLabel: string; reason: string }) {
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  return <TooltipProvider delay={200}>
    <Tooltip open={open} onOpenChange={(next, details) => {
      // A tap presses the trigger; that must open the tooltip, not close it again.
      if (!next && details?.reason === 'trigger-press') return
      setOpen(next)
    }}>
      <TooltipTrigger render={<button type="button" className="nfs-tip nfs-lock-tip" aria-label={`Why ${roleLabel} cannot get ${eventLabel}`} aria-describedby={descriptionId} onClick={() => setOpen(true)} />}>
        <Lock aria-hidden="true" strokeWidth={1.75} />
      </TooltipTrigger>
      <span id={descriptionId} className="settings-visually-hidden">{reason}</span>
      <TooltipContent role="tooltip" side="top" className="nfs-tip-content">{reason}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}
