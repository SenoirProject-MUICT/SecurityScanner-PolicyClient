import { useEffect, useState, type FormEvent } from 'react'
import { useBlocker } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { AlertCircle } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { WorkspaceNameCounter } from '@/components/workspace-name-counter'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { AppearanceRow } from './appearance-row'
import { BannerRow } from './banner-row'
import { SettingsPageHeader } from './settings-page-header'
import { sectionTitles } from './sections'

/** General: name, banner and appearance. Owns the unsaved-name bar and the discard confirmation. */
export function GeneralSection({ workspace, canEdit }: { workspace: WorkspaceOption; canEdit: boolean }) {
  const reduceMotion = useReducedMotion()
  const { updateWorkspace, isMutating } = useWorkspaces()
  const [name, setName] = useState(workspace.name)
  const [nameError, setNameError] = useState('')
  const hasUnsavedName = Boolean(canEdit && name.trim() !== workspace.name)
  const blocker = useBlocker(hasUnsavedName)
  const setHasUnsavedChanges = useWorkspaceStore((state) => state.setHasUnsavedChanges)

  useEffect(() => {
    setHasUnsavedChanges(hasUnsavedName)
    return () => setHasUnsavedChanges(false)
  }, [hasUnsavedName, setHasUnsavedChanges])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNameError('')
    const cleanedName = name.trim()
    if (!cleanedName) { setNameError('Enter a workspace name.'); return }
    try {
      await updateWorkspace(workspace.id, cleanedName)
      setName(cleanedName)
      toast.success('Workspace settings saved')
      document.getElementById('workspace-name')?.focus()
    } catch (cause) {
      setNameError(cause instanceof Error ? cause.message : 'Could not update the workspace. Try again.')
    }
  }

  const { title, description } = sectionTitles.general
  return <>
    <SettingsPageHeader title={title} description={description} />

    <SettingsSection id="details" title="Details" description="Shared with everyone in the workspace." headingTabIndex={-1}>
      <form id="workspace-name-form" onSubmit={(event) => void save(event)}>
        <SettingsRow label="Workspace name" htmlFor="workspace-name" helpId="workspace-name-hint" help={canEdit ? 'Choose a name your team will recognize.' : 'Only the workspace owner can change this name.'}>
          <Input id="workspace-name" value={name} maxLength={100} required disabled={!canEdit} aria-invalid={Boolean(nameError)} aria-describedby={`workspace-name-hint workspace-name-counter${nameError ? ' workspace-name-error' : ''}`} onChange={(event) => { setName(event.target.value); setNameError('') }} />
          <p id="workspace-name-counter" className="ws-name-counter"><WorkspaceNameCounter length={name.length} /></p>
          {canEdit && nameError && <p id="workspace-name-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{nameError}</p>}
        </SettingsRow>
      </form>
    </SettingsSection>

    <SettingsSection id="banner" title="Banner" description="Shown at the top of the sidebar and on All workspaces." headingTabIndex={-1}>
      <BannerRow workspace={workspace} canEdit={canEdit} />
    </SettingsSection>

    <SettingsSection id="appearance" title="Appearance" description="Applies to you on this device only." headingTabIndex={-1}>
      <AppearanceRow />
    </SettingsSection>

    <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(open) => { if (!open && blocker.state === 'blocked') blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle><AlertDialogDescription>Your new workspace name hasn’t been saved.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (blocker.state === 'blocked') blocker.proceed() }}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {typeof document !== 'undefined' && createPortal(<AnimatePresence initial={false}>
      {hasUnsavedName && <motion.div key="workspace-unsaved-bar" className="workspace-unsaved-bar" role="status" initial={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} animate={{ opacity: 1, transform: 'translateY(0px)' }} exit={{ opacity: 0, transform: reduceMotion ? 'translateY(0px)' : 'translateY(8px)' }} transition={{ duration: reduceMotion ? 0.12 : 0.2, ease: [0.23, 1, 0.32, 1] }}>
        <div><strong>Unsaved changes</strong><span>Your workspace name hasn’t been updated yet.</span></div>
        <div className="workspace-unsaved-actions"><Button type="button" variant="ghost" disabled={isMutating} onClick={() => { setName(workspace.name); setNameError(''); document.getElementById('workspace-name')?.focus() }}>Discard</Button><Button type="submit" form="workspace-name-form" className="primary-action" disabled={isMutating || !name.trim()}>{isMutating ? 'Saving…' : 'Save changes'}</Button></div>
      </motion.div>}
    </AnimatePresence>, document.body)}
  </>
}
