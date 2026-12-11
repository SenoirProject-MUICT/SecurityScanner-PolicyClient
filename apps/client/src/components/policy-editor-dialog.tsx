import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useBlocker } from 'react-router'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { Command } from 'cmdk'
import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm, useFormState, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ArrowDown, ArrowUp, Check, ChevronDown, CornerDownLeft, FileText, Info, LoaderCircle, Save, Search, Send, Settings2, TriangleAlert } from 'lucide-react'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { isPolicyApproved, type Policy, type PolicyDraftInput, type PolicySubmitStatus } from '@/libs/policies'
import { useLabels } from '@/libs/labels/hooks'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'

const MIN_EFFECTIVE_YEAR = 1900
const MAX_EFFECTIVE_YEAR = 2100
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function isValidEffectiveDate(value: string) {
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < MIN_EFFECTIVE_YEAR || year > MAX_EFFECTIVE_YEAR) return false
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}

const schema = z.object({
  name: z.string().trim().min(3, 'Use at least 3 characters for the policy name.').max(80, 'Keep the policy name under 80 characters.'),
  description: z.string().trim().max(500, 'Keep the summary under 500 characters.'),
  labels: z.array(z.string()),
  duration: z.enum(['permanent', 'range']),
  effectiveFrom: z.string(),
  effectiveUntil: z.string(),
}).superRefine((values, context) => {
  if (values.duration !== 'range') return
  const fromValid = Boolean(values.effectiveFrom) && isValidEffectiveDate(values.effectiveFrom)
  const untilValid = Boolean(values.effectiveUntil) && isValidEffectiveDate(values.effectiveUntil)
  if (!values.effectiveFrom) context.addIssue({ code: 'custom', path: ['effectiveFrom'], message: 'Choose when this policy starts.' })
  else if (!fromValid) context.addIssue({ code: 'custom', path: ['effectiveFrom'], message: `Choose a start date between ${MIN_EFFECTIVE_YEAR} and ${MAX_EFFECTIVE_YEAR}.` })
  if (!values.effectiveUntil) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: 'Choose when this policy ends.' })
  else if (!untilValid) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: `Choose an end date between ${MIN_EFFECTIVE_YEAR} and ${MAX_EFFECTIVE_YEAR}.` })
  if (fromValid && untilValid && values.effectiveUntil < values.effectiveFrom) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: 'The end date must be after the start date.' })
})
type Values = z.infer<typeof schema>
const emptyValues: Values = { name: '', description: '', labels: [], duration: 'permanent', effectiveFrom: '', effectiveUntil: '' }

function toFormValues(policy: Policy): Values {
  return {
    name: policy.name, description: policy.description, labels: policy.labels,
    duration: policy.effectiveFrom || policy.effectiveUntil ? 'range' : 'permanent',
    effectiveFrom: policy.effectiveFrom ?? '', effectiveUntil: policy.effectiveUntil ?? '',
  }
}

export function PolicyEditorDialog({ open, policy, starter, onOpenChange, onSave, onReloadLatest }: { open: boolean; policy: Policy | null; starter?: Pick<PolicyDraftInput, 'name' | 'description'>; onOpenChange: (open: boolean) => void; onSave: (input: PolicyDraftInput, signal?: AbortSignal, expectedVersion?: number) => Promise<Policy>; onReloadLatest?: () => Promise<Policy | undefined> }) {
  const { labels } = useLabels()
  const { reviewStatus, reviewEnabled, refetch: refetchSettings } = useWorkspaceSettings()
  const navigate = useWorkspaceNavigate()
  const [labelDialogOpen, setLabelDialogOpen] = useState(false)
  const [labelSearch, setLabelSearch] = useState('')
  const labelTriggerRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)
  const submitControllerRef = useRef<AbortController | null>(null)
  const [activeLabelOption, setActiveLabelOption] = useState('')
  const [savingAs, setSavingAs] = useState<PolicySubmitStatus | null>(null)
  const [baseVersion, setBaseVersion] = useState<number | null>(null)
  const [conflictMessage, setConflictMessage] = useState('')
  const [isReloading, setIsReloading] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  if (!open && (confirmDiscardOpen || discarding)) {
    setConfirmDiscardOpen(false)
    setDiscarding(false)
  }
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: emptyValues, mode: 'onBlur' })
  const { isDirty } = useFormState({ control: form.control })
  const currentLabels = useWatch({ control: form.control, name: 'labels' })
  const duration = useWatch({ control: form.control, name: 'duration' })
  const blocker = useBlocker(open && isDirty && savingAs === null && !discarding)

  // An admin may have switched review since this page loaded.
  useEffect(() => { if (open) void refetchSettings() }, [open, refetchSettings])

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      submitControllerRef.current?.abort()
      submitControllerRef.current = null
      return
    }
    // Keep the user's typed text and base version intact if the policy refetches while the dialog is open.
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setBaseVersion(policy?.version ?? null)
    setConflictMessage('')
    form.reset(policy ? toFormValues(policy) : { ...emptyValues, ...starter })
  }, [open, policy, starter, form])

  useEffect(() => () => { submitControllerRef.current?.abort() }, [])

  async function submit(values: Values, status: PolicySubmitStatus) {
    submitControllerRef.current?.abort()
    const controller = new AbortController()
    submitControllerRef.current = controller
    flushSync(() => setSavingAs(status))
    setConflictMessage('')
    try {
      await onSave({
        name: values.name.trim(), description: values.description.trim(), labels: values.labels,
        status, effectiveFrom: values.duration === 'range' ? values.effectiveFrom : null,
        effectiveUntil: values.duration === 'range' ? values.effectiveUntil : null,
      }, controller.signal, baseVersion ?? undefined)
    } catch (error) {
      if (!controller.signal.aborted && error instanceof ApiError && error.status === HttpStatus.Conflict) {
        setConflictMessage(error.message)
      }
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
        setSavingAs(null)
      }
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      onOpenChange(true)
      return
    }
    if (savingAs !== null) {
      submitControllerRef.current?.abort()
      submitControllerRef.current = null
      flushSync(() => {
        setSavingAs(null)
        setDiscarding(true)
      })
      onOpenChange(false)
      return
    }
    if (isDirty) {
      setConfirmDiscardOpen(true)
      return
    }
    onOpenChange(false)
  }

  function keepEditing() {
    setConfirmDiscardOpen(false)
    if (blocker.state === 'blocked') blocker.reset()
  }

  function discardChanges() {
    submitControllerRef.current?.abort()
    submitControllerRef.current = null
    flushSync(() => {
      setConfirmDiscardOpen(false)
      setSavingAs(null)
      setDiscarding(true)
    })
    if (blocker.state === 'blocked') {
      blocker.proceed()
    } else {
      onOpenChange(false)
    }
  }

  async function loadLatest() {
    if (!onReloadLatest) return
    setIsReloading(true)
    try {
      const latest = await onReloadLatest()
      if (latest) {
        setBaseVersion(latest.version)
        setConflictMessage('')
        form.reset(toFormValues(latest))
      }
    } finally { setIsReloading(false) }
  }

  function toggleLabel(label: string) {
    const selected = currentLabels.includes(label)
    form.setValue('labels', selected ? currentLabels.filter((item) => item !== label) : [...currentLabels, label], { shouldDirty: true, shouldValidate: true })
  }

  const dateRange = duration === 'range'
  const isPublished = Boolean(policy && isPolicyApproved(policy))
  const saveStatus: PolicySubmitStatus = reviewEnabled ? 'pending' : 'active'
  const notice = reviewEnabled
    ? isPublished ? 'This policy is approved. Changing its name, summary, labels, or dates sends it back for admin approval, and it stops applying until an admin approves it again.' : policy?.status === 'pending' ? 'This policy is waiting for approval. Saving it as a draft withdraws it from review.' : ''
    : reviewEnabled === false && policy?.status === 'inactive' ? 'This policy is turned off. Saving keeps it off until an admin turns it on.' : ''
  const intro = reviewEnabled === undefined ? '' : reviewEnabled ? ' A workspace admin approves it before AI checks use it.' : isPublished ? ' Changes apply as soon as you save.' : ' Publish it now, or keep it as a draft.'
  // Without review, a published policy stays published; admins switch it off from its page.
  // Until the setting is known, don't offer to unpublish one either.
  const canSaveDraft = !(isPublished && reviewEnabled !== true)
  const unavailableMessage = `Policy review settings couldn’t be loaded right now, so ${canSaveDraft
    ? `publishing and submitting are unavailable. You can still save this as a draft.${policy?.status === 'pending' ? ' Saving it as a draft withdraws it from review.' : ''}`
    : 'changes can’t be saved right now.'}`
  const primaryContent = reviewEnabled ? <>Submit for approval<Send size={14} /></> : isPublished ? <>Save changes<Save size={14} /></> : <>Publish policy<Check size={14} /></>
  const primaryBusyLabel = reviewEnabled ? 'Submitting…' : isPublished ? 'Saving…' : 'Publishing…'
  return <><Dialog open={open} onOpenChange={handleOpenChange}><DialogContent className="policy-dialog"><DialogHeader className="policy-dialog-header"><span className="dialog-icon"><FileText size={18} /></span><div><DialogTitle>{policy ? 'Update policy' : 'Create a policy'}</DialogTitle><DialogDescription>Define the policy and when it applies.{intro}</DialogDescription></div></DialogHeader>
    <form onSubmit={(event) => void form.handleSubmit((values) => submit(values, saveStatus))(event)} noValidate><FieldGroup className="policy-fields">
      {notice && <p className="policy-approval-notice"><Info aria-hidden="true" />{notice}</p>}
      <Controller control={form.control} name="name" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}><FieldLabel htmlFor={field.name}>Policy name</FieldLabel><Input {...field} id={field.name} aria-invalid={fieldState.invalid} placeholder="e.g. Secure code review" autoComplete="off" />{fieldState.invalid && <FieldError errors={[fieldState.error]} />}</Field>} />
      <Controller control={form.control} name="description" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}><FieldLabel htmlFor={field.name}>Summary <span className="optional-label">Optional</span></FieldLabel><Textarea {...field} id={field.name} aria-invalid={fieldState.invalid} placeholder="What should someone know about this policy?" rows={3} /><FieldDescription>Keep it short and easy to scan.</FieldDescription>{fieldState.invalid && <FieldError errors={[fieldState.error]} />}</Field>} />
      <Field><FieldLabel>Labels <span className="optional-label">Optional</span></FieldLabel><div className="label-select-row"><button ref={labelTriggerRef} type="button" className="label-select-trigger" aria-haspopup="dialog" aria-expanded={labelDialogOpen} onClick={() => { setLabelSearch(''); setLabelDialogOpen(true) }}><span className="label-select-value">{currentLabels.length ? currentLabels.map((label) => <PolicyLabelBadge label={label} className="label-select-chip" key={label} />) : <span className="label-none">None yet</span>}</span><ChevronDown aria-hidden="true" /></button><Button type="button" variant="outline" size="icon" className="label-settings-button" aria-label="Manage labels" title="Manage labels" onClick={() => navigate('/labels')}><Settings2 /></Button></div>
        <FieldDescription>Choose from labels already in your workspace.</FieldDescription>
      </Field>
      <Field><FieldLabel>Applies</FieldLabel><Controller control={form.control} name="duration" render={({ field }) => <ToggleGroup className="duration-toggle-group" variant="outline" value={[field.value]} onValueChange={(values) => { if (values[0]) field.onChange(values[0]) }} aria-label="Policy duration"><ToggleGroupItem value="permanent">Permanent</ToggleGroupItem><ToggleGroupItem value="range">Date range</ToggleGroupItem></ToggleGroup>} /><FieldDescription>{dateRange ? 'The policy applies only within these dates.' : 'Stays in effect until switched off.'}</FieldDescription>
        {dateRange && <div className="date-range-fields"><Controller control={form.control} name="effectiveFrom" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}><FieldLabel htmlFor="effective-from">Starts on</FieldLabel><Input {...field} id="effective-from" type="date" min={`${MIN_EFFECTIVE_YEAR}-01-01`} max={`${MAX_EFFECTIVE_YEAR}-12-31`} aria-invalid={fieldState.invalid} />{fieldState.invalid && <FieldError errors={[fieldState.error]} />}</Field>} /><Controller control={form.control} name="effectiveUntil" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}><FieldLabel htmlFor="effective-until">Ends on</FieldLabel><Input {...field} id="effective-until" type="date" min={`${MIN_EFFECTIVE_YEAR}-01-01`} max={`${MAX_EFFECTIVE_YEAR}-12-31`} aria-invalid={fieldState.invalid} />{fieldState.invalid && <FieldError errors={[fieldState.error]} />}</Field>} /></div>}
      </Field>
    </FieldGroup>
    {conflictMessage && <div className="policy-approval-notice items-center mt-4" role="alert"><TriangleAlert aria-hidden="true" /><span className="min-w-0 flex-1">{conflictMessage} Your typed changes are still here.</span>{policy && onReloadLatest && <Button type="button" variant="outline" size="sm" disabled={isReloading} onClick={() => void loadLatest()}>{isReloading ? 'Loading…' : 'Load latest'}</Button>}</div>}
    {reviewStatus === 'unavailable' && <SettingsUnavailableNotice id="policy-settings-unavailable" className="mt-4" message={unavailableMessage} onRetry={() => void refetchSettings()} />}
    <DialogFooter className="policy-dialog-footer"><Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>Cancel</Button>{canSaveDraft && <Button type="button" variant="outline" disabled={savingAs !== null} onClick={(event) => void form.handleSubmit((values) => submit(values, 'draft'))(event)}>{savingAs === 'draft' ? <><LoaderCircle className="spin-icon" size={15} /> Saving…</> : 'Save as draft'}</Button>}<Button type="submit" disabled={savingAs !== null || reviewStatus !== 'ready'} aria-describedby={reviewStatus === 'unavailable' ? 'policy-settings-unavailable' : undefined} className="dialog-submit">{savingAs !== null && savingAs !== 'draft' ? <><LoaderCircle className="spin-icon" size={15} /> {primaryBusyLabel}</> : reviewStatus === 'loading' ? <><LoaderCircle className="spin-icon" size={15} /> Checking settings…</> : primaryContent}</Button></DialogFooter></form>
  </DialogContent></Dialog>
  <AlertDialog open={confirmDiscardOpen || blocker.state === 'blocked'} onOpenChange={(nextOpen) => { if (!nextOpen) keepEditing() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
        <AlertDialogDescription>Your edits to this policy haven’t been saved yet and will be lost if you leave.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep editing</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={discardChanges}>Discard changes</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
  <Dialog open={labelDialogOpen} onOpenChange={(nextOpen) => { setLabelDialogOpen(nextOpen); if (!nextOpen) { setLabelSearch(''); setActiveLabelOption('') } }}><DialogContent className="label-picker-dialog" finalFocus={labelTriggerRef}><DialogHeader><DialogTitle>Choose labels</DialogTitle><DialogDescription>Select one or more existing labels for this policy.</DialogDescription></DialogHeader><Command className="label-command" label="Choose policy labels" shouldFilter value={activeLabelOption} onValueChange={setActiveLabelOption}><label className="label-picker-search"><Search aria-hidden="true" /><Command.Input value={labelSearch} onValueChange={setLabelSearch} placeholder="Search labels…" aria-label="Search labels" /></label><Command.List className="label-picker-options"><Command.Empty className="label-picker-no-results">{labels.length ? 'No labels match your search.' : 'No labels yet. Use the settings button to create one.'}</Command.Empty><Command.Group>{labels.map((label) => { const selected = currentLabels.includes(label); return <Command.Item value={label} key={label} aria-pressed={selected} onSelect={() => toggleLabel(label)} className="label-picker-option"><span className={`label-picker-check ${selected ? 'is-selected' : ''}`}>{selected && <Check aria-hidden="true" />}</span><span>{label}</span></Command.Item> })}</Command.Group></Command.List><div className="label-picker-keyboard"><span><kbd><ArrowUp /></kbd><kbd><ArrowDown /></kbd> navigate</span><span><kbd><CornerDownLeft /></kbd> toggle</span><kbd>ESC</kbd></div></Command><DialogFooter className="label-picker-footer"><span>{currentLabels.length} selected</span><Button type="button" onClick={() => setLabelDialogOpen(false)}>Done</Button></DialogFooter></DialogContent></Dialog></>
}

