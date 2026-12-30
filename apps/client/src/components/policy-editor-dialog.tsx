import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { flushSync } from 'react-dom'
import { useBlocker } from 'react-router'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { Command } from 'cmdk'
import { LabelDot } from '@/components/label-dot'
import { zodResolver } from '@hookform/resolvers/zod'
import { Controller, useForm, useFormState, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ArrowDown, ArrowUp, Check, ChevronDown, CircleHelp, CornerDownLeft, Info, Save, Search, Send, Settings2, TriangleAlert } from 'lucide-react'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { ScrollArea } from '@/components/ui/scroll-area'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DateRangePicker } from '@/components/ui/date-range-picker'
import { daysInRange, formatDateKey, isValidEffectiveDate, MAX_EFFECTIVE_YEAR, MIN_EFFECTIVE_YEAR } from '@/libs/policies/effective-dates'
import { POLICY_NAME_COUNTER_FROM, POLICY_NAME_MAX_LENGTH, POLICY_SUMMARY_ANNOUNCE_TEN_LEFT, POLICY_SUMMARY_MAX_LENGTH, POLICY_SUMMARY_WARNING_LENGTH } from '@/constants/policy'
import { isPolicyApproved, POLICY_SEVERITIES, policySeverity, toDateKey, type Policy, type PolicyDraftInput, type PolicySubmitStatus } from '@/libs/policies'
import { useLabels } from '@/libs/labels/hooks'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { severityLabel } from '@/libs/scan-reviews/format'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'

type Values = {
  name: string
  description: string
  labels: string[]
  severity: 'low' | 'medium' | 'high'
  duration: 'permanent' | 'range'
  effectiveFrom: string
  effectiveUntil: string
}

function makeSchema() {
  return z.object({
    name: z.string().trim().min(3, i18n.t('policies:policyEditor.validation.nameMin')).max(POLICY_NAME_MAX_LENGTH, i18n.t('policies:policyEditor.validation.nameMax', { max: POLICY_NAME_MAX_LENGTH })),
    description: z.string().trim().max(POLICY_SUMMARY_MAX_LENGTH, i18n.t('policies:policyEditor.validation.summaryMax', { max: POLICY_SUMMARY_MAX_LENGTH })),
    labels: z.array(z.string()),
    severity: z.enum(['low', 'medium', 'high']),
    duration: z.enum(['permanent', 'range']),
    effectiveFrom: z.string(),
    effectiveUntil: z.string(),
  }).superRefine((values, context) => {
    if (values.duration !== 'range') return
    const fromValid = Boolean(values.effectiveFrom) && isValidEffectiveDate(values.effectiveFrom)
    const untilValid = Boolean(values.effectiveUntil) && isValidEffectiveDate(values.effectiveUntil)
    if (!values.effectiveFrom) context.addIssue({ code: 'custom', path: ['effectiveFrom'], message: i18n.t('policies:policyEditor.validation.startRequired') })
    else if (!fromValid) context.addIssue({ code: 'custom', path: ['effectiveFrom'], message: i18n.t('policies:policyEditor.validation.startRange', { min: MIN_EFFECTIVE_YEAR, max: MAX_EFFECTIVE_YEAR }) })
    if (!values.effectiveUntil) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: i18n.t('policies:policyEditor.validation.endRequired') })
    else if (!untilValid) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: i18n.t('policies:policyEditor.validation.endRange', { min: MIN_EFFECTIVE_YEAR, max: MAX_EFFECTIVE_YEAR }) })
    if (fromValid && untilValid && values.effectiveUntil < values.effectiveFrom) context.addIssue({ code: 'custom', path: ['effectiveUntil'], message: i18n.t('policies:policyEditor.validation.endAfterStart') })
  })
}
const emptyValues: Values = { name: '', description: '', labels: [], severity: 'medium', duration: 'permanent', effectiveFrom: '', effectiveUntil: '' }

const dayCountLabel = (days: number) => days === 1
  ? i18n.t('policies:policyEditor.dayCountOne', { n: days })
  : i18n.t('policies:policyEditor.dayCountMany', { n: days })

function toFormValues(policy: Policy): Values {
  return {
    name: policy.name, description: policy.description, labels: policy.labels, severity: policySeverity(policy),
    duration: policy.effectiveFrom || policy.effectiveUntil ? 'range' : 'permanent',
    effectiveFrom: policy.effectiveFrom ?? '', effectiveUntil: policy.effectiveUntil ?? '',
  }
}

/** What a duplicate starts from: the text, severity and labels. Dates, approvals and history stay behind. */
function toCopyValues(policy: Policy): Values {
  // Never leave half of a two-part character at the cut.
  const name = `${i18n.t('policies:policyEditor.copyPrefix')} ${policy.name}`.slice(0, POLICY_NAME_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
  return { ...emptyValues, name, description: policy.description, labels: [...policy.labels], severity: policySeverity(policy) }
}

/**
 * A help toggletip for a field label. It opens on click and tap, on keyboard focus
 * (so a screen reader hears the copy without a mouse) and, on desktop, on hover.
 */
function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const suppressFocusOpen = useRef(false)
  const isMobile = useIsMobile()
  function closeHelp() {
    suppressFocusOpen.current = true
    setOpen(false)
  }
  return <Popover open={open} onOpenChange={(next) => { if (!next) suppressFocusOpen.current = true; setOpen(next) }}>
    <PopoverTrigger
      className="field-help"
      aria-label={label}
      openOnHover={!isMobile}
      delay={300}
      onFocus={(event) => { if (!isMobile && !suppressFocusOpen.current && event.currentTarget.matches(':focus-visible')) setOpen(true) }}
      onBlur={() => { suppressFocusOpen.current = false }}
      onKeyDown={(event) => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); closeHelp() } }}
    ><CircleHelp aria-hidden="true" /></PopoverTrigger>
    <PopoverContent className="field-help-popover" align="start" side="top" sideOffset={8} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeHelp() } }}>{children}</PopoverContent>
  </Popover>
}

/** Label names are one label whatever their capitals. */
const labelNameKey = (label: string) => label.toLocaleLowerCase()

export function PolicyEditorDialog({ open, policy, starter, copyOf, onOpenChange, onSave, onReloadLatest }: { open: boolean; policy: Policy | null; starter?: Pick<PolicyDraftInput, 'name' | 'description'> & { labels?: string[] }; /** With no `policy`: a new draft filled in from this one. A newer version of it updates the untouched fields. */ copyOf?: Policy; onOpenChange: (open: boolean) => void; onSave: (input: PolicyDraftInput, signal?: AbortSignal, expectedVersion?: number) => Promise<Policy>; onReloadLatest?: () => Promise<Policy | undefined> }) {
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  // Rebuild the schema when the language changes so its messages stay current.
  const schema = useMemo(() => makeSchema(), [t]) // eslint-disable-line react-hooks/exhaustive-deps
  const { labels, labelRecords, refetchNames } = useLabels()
  const { reviewStatus, reviewEnabled, refetch: refetchSettings } = useWorkspaceSettings()
  const navigate = useWorkspaceNavigate()
  const [labelDialogOpen, setLabelDialogOpen] = useState(false)
  const [labelSearch, setLabelSearch] = useState('')
  const labelTriggerRef = useRef<HTMLButtonElement>(null)
  const summaryRef = useRef<HTMLTextAreaElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const wasOpenRef = useRef(false)
  const submitControllerRef = useRef<AbortController | null>(null)
  const [activeLabelOption, setActiveLabelOption] = useState('')
  const [savingAs, setSavingAs] = useState<PolicySubmitStatus | null>(null)
  const [baseVersion, setBaseVersion] = useState<number | null>(null)
  const [conflictMessage, setConflictMessage] = useState('')
  // The labels this edit started from: the server applies only what changed since, so renames stay.
  const [baseLabels, setBaseLabels] = useState<string[]>([])
  const [labelError, setLabelError] = useState('')
  // A copy only: the label that was deleted while it was open, and a save that did not get through.
  const [goneLabel, setGoneLabel] = useState('')
  const [saveError, setSaveError] = useState('')
  const copiedRef = useRef<Policy | undefined>(undefined)
  // Names chosen in the picker of a new policy, and a copy's own. A starter's are not: saving creates them.
  const pickedLabelsRef = useRef(new Set<string>())
  const [isReloading, setIsReloading] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [pasteShortened, setPasteShortened] = useState(false)
  const [summaryAnnouncement, setSummaryAnnouncement] = useState('')
  const [bodyScrolled, setBodyScrolled] = useState(false)
  if (!open && (confirmDiscardOpen || discarding)) {
    setConfirmDiscardOpen(false)
    setDiscarding(false)
  }
  if (!open && (pasteShortened || summaryAnnouncement || bodyScrolled)) {
    setPasteShortened(false)
    setSummaryAnnouncement('')
    setBodyScrolled(false)
  }
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: emptyValues, mode: 'onSubmit', reValidateMode: 'onChange' })
  const { isDirty, errors } = useFormState({ control: form.control })
  const currentLabels = useWatch({ control: form.control, name: 'labels' }) ?? []
  // A starter or an old policy may spell a label differently: show it once, as the library spells it. A new policy
  // saves that spelling; on an edit the server compares ignoring capitals and keeps the policy's own.
  const librarySpelling = new Map(labelRecords.map((record) => [labelNameKey(record.name), record.name]))
  const oneSpelling = (names: string[]) => [...new Map(names.map((name) => [labelNameKey(name), librarySpelling.get(labelNameKey(name)) ?? name])).values()]
  const duration = useWatch({ control: form.control, name: 'duration' })
  const severity = useWatch({ control: form.control, name: 'severity' })
  const nameValue = useWatch({ control: form.control, name: 'name' }) ?? ''
  const description = useWatch({ control: form.control, name: 'description' }) ?? ''
  const effectiveFrom = useWatch({ control: form.control, name: 'effectiveFrom' }) ?? ''
  const effectiveUntil = useWatch({ control: form.control, name: 'effectiveUntil' }) ?? ''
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
    setBaseLabels(policy?.labels ?? [])
    setConflictMessage('')
    setLabelError('')
    setGoneLabel('')
    setSaveError('')
    pickedLabelsRef.current.clear()
    form.reset(policy ? toFormValues(policy) : { ...emptyValues, ...starter, labels: starter?.labels ? [...starter.labels] : [] })
    copiedRef.current = undefined
  }, [open, policy, starter, form])

  useEffect(() => {
    if (!open || !copyOf || copiedRef.current === copyOf) return
    copiedRef.current = copyOf
    // A copied label that has been deleted is refused, not created again.
    copyOf.labels.forEach((label) => pickedLabelsRef.current.add(label))
    form.reset(toCopyValues(copyOf), { keepDirtyValues: true, keepDirty: true })
  }, [open, copyOf, form])

  useEffect(() => () => { submitControllerRef.current?.abort() }, [])

  // Grow the summary so every line is visible and the dialog body is the only scroll area.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(growSummary)
    return () => cancelAnimationFrame(frame)
  }, [open, description])

  function growSummary() {
    const element = summaryRef.current
    if (!element) return
    element.style.height = 'auto'
    const border = element.offsetHeight - element.clientHeight
    element.style.height = `${element.scrollHeight + border}px`
  }

  function handleSummaryChange(event: React.ChangeEvent<HTMLTextAreaElement>, onChange: (value: string) => void) {
    const next = event.target.value.slice(0, POLICY_SUMMARY_MAX_LENGTH)
    const previous = description.length
    onChange(next)
    setPasteShortened(false)
    if (next.length >= POLICY_SUMMARY_MAX_LENGTH) setSummaryAnnouncement(t('policyEditor.summary.limitReached'))
    else if (previous < POLICY_SUMMARY_ANNOUNCE_TEN_LEFT && next.length >= POLICY_SUMMARY_ANNOUNCE_TEN_LEFT) setSummaryAnnouncement(t('policyEditor.summary.tenLeft'))
    else if (previous < POLICY_SUMMARY_WARNING_LENGTH && next.length >= POLICY_SUMMARY_WARNING_LENGTH) setSummaryAnnouncement(t('policyEditor.summary.fiftyLeft'))
    else if (next.length < POLICY_SUMMARY_WARNING_LENGTH) setSummaryAnnouncement('')
    growSummary()
  }

  function handleSummaryPaste(event: ClipboardEvent<HTMLTextAreaElement>, onChange: (value: string) => void) {
    const text = event.clipboardData.getData('text')
    const target = event.currentTarget
    const start = target.selectionStart ?? target.value.length
    const end = target.selectionEnd ?? start
    const room = Math.max(0, POLICY_SUMMARY_MAX_LENGTH - (target.value.length - (end - start)))
    if (text.length <= room) { setPasteShortened(false); return }
    event.preventDefault()
    const inserted = text.slice(0, room)
    const next = target.value.slice(0, start) + inserted + target.value.slice(end)
    onChange(next)
    setPasteShortened(true)
    setSummaryAnnouncement(t('policyEditor.summary.limitReached'))
    requestAnimationFrame(() => {
      const caret = start + inserted.length
      target.setSelectionRange(caret, caret)
      growSummary()
    })
  }

  async function submit(values: Values, status: PolicySubmitStatus) {
    submitControllerRef.current?.abort()
    const controller = new AbortController()
    submitControllerRef.current = controller
    flushSync(() => setSavingAs(status))
    setConflictMessage('')
    setLabelError('')
    setGoneLabel('')
    setSaveError('')
    try {
      await onSave({
        name: values.name.trim(), description: values.description.trim(), labels: oneSpelling(values.labels), severity: values.severity,
        status, effectiveFrom: values.duration === 'range' ? values.effectiveFrom : null,
        effectiveUntil: values.duration === 'range' ? values.effectiveUntil : null,
        baseLabels: policy ? baseLabels : undefined,
        pickedLabels: policy ? undefined : oneSpelling(values.labels.filter((label) => pickedLabelsRef.current.has(label))),
      }, controller.signal, baseVersion ?? undefined)
    } catch (error) {
      if (!controller.signal.aborted && copyOf) {
        await showCopyError(error, values.labels, controller.signal)
      } else if (!controller.signal.aborted && error instanceof ApiError && error.status === HttpStatus.Conflict) {
        if (error.reason === 'label_changed') {
          await loadCurrentLabels(values.labels, controller.signal)
          if (!controller.signal.aborted) {
            setLabelError(error.message)
            labelTriggerRef.current?.focus()
          }
        } else {
          setConflictMessage(error.message)
        }
      }
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
        setSavingAs(null)
      }
    }
  }

  /** A copy keeps everything typed; a deleted label stays chosen until the person removes it. */
  async function showCopyError(error: unknown, chosen: string[], signal: AbortSignal) {
    if (error instanceof ApiError && error.reason === 'label_changed') {
      const names = new Set((await refetchNames()).map(labelNameKey))
      if (signal.aborted) return
      const gone = chosen.find((label) => !names.has(labelNameKey(label)))
      if (gone) setGoneLabel(gone)
      else setLabelError(error.message)
      labelTriggerRef.current?.focus()
      return
    }
    // A refusal says why; anything else never reached the server, or the server broke.
    setSaveError(error instanceof ApiError && error.status && error.status < 500 ? error.message : t('policyEditor.saveFailed'))
  }

  /** Shows the labels as they are now, keeping the person's additions and removals that still make sense. */
  async function loadCurrentLabels(chosen: string[], signal: AbortSignal) {
    // Policies first: the names are read from the refetched list.
    const latest = await onReloadLatest?.()
    const names = await refetchNames()
    if (signal.aborted) return
    const key = labelNameKey
    if (!policy) {
      // A new policy: drop the picked names that are gone, so saving again cannot bring them back.
      const nameKeys = new Set(names.map(key))
      form.setValue('labels', chosen.filter((label) => !pickedLabelsRef.current.has(label) || nameKeys.has(key(label))), { shouldDirty: true })
      return
    }
    if (!latest) return
    const chosenKeys = new Set(chosen.map(key))
    const baseKeys = new Set(baseLabels.map(key))
    const removedKeys = new Set(baseLabels.map(key).filter((label) => !chosenKeys.has(label)))
    const existingKeys = new Set([...names, ...latest.labels].map(key))
    const kept = latest.labels.filter((label) => !removedKeys.has(key(label)))
    const keptKeys = new Set(kept.map(key))
    const added = chosen.filter((label) => !baseKeys.has(key(label)) && !keptKeys.has(key(label)) && existingKeys.has(key(label)))
    form.setValue('labels', [...kept, ...added], { shouldDirty: true })
    setBaseLabels(latest.labels)
  }

  function focusFirstInvalid() {
    requestAnimationFrame(() => {
      const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      if (!field) return
      field.focus()
      field.scrollIntoView({ block: 'center' })
    })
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
        setBaseLabels(latest.labels)
        setConflictMessage('')
        setLabelError('')
        form.reset(toFormValues(latest))
      }
    } finally { setIsReloading(false) }
  }

  function toggleLabel(label: string) {
    const isThis = (other: string) => labelNameKey(other) === labelNameKey(label)
    const selected = currentLabels.some(isThis)
    if (selected) [...pickedLabelsRef.current].filter(isThis).forEach((other) => pickedLabelsRef.current.delete(other))
    else pickedLabelsRef.current.add(label)
    form.setValue('labels', selected ? currentLabels.filter((other) => !isThis(other)) : [...currentLabels, label], { shouldDirty: true, shouldValidate: true })
  }

  const isStarterDraft = !policy && Boolean(starter)
  const isDraftOnly = isStarterDraft || Boolean(copyOf)
  const shownLabelError = goneLabel && currentLabels.includes(goneLabel) ? t('policyEditor.labelGone', { name: goneLabel }) : labelError
  // A deleted label of a copy is in no list any more, yet must be there to be unticked.
  const pickerLabels = oneSpelling(copyOf ? [...labels, ...currentLabels] : labels)
  const isPublished = Boolean(policy && isPolicyApproved(policy))
  const saveStatus: PolicySubmitStatus = isDraftOnly ? 'draft' : reviewEnabled ? 'pending' : 'active'
  // An approved policy stays approved when its labels are all that changed, so saving then submits nothing.
  const changedFields = Object.keys(form.formState.dirtyFields)
  const onlyLabelsChanged = isPublished && changedFields.length === 1 && changedFields[0] === 'labels'
  const submitsForApproval = reviewEnabled && !onlyLabelsChanged
  const notice = reviewEnabled
    ? isPublished ? t('policyEditor.notice.approved') : policy?.status === 'pending' ? t('policyEditor.notice.pending') : ''
    : reviewEnabled === false && policy?.status === 'inactive' ? t('policyEditor.notice.off') : ''
  const intro = reviewEnabled === undefined
    ? ''
    : reviewEnabled
      ? ` ${t('policyEditor.intro.review')}`
      : isPublished
        ? ` ${t('policyEditor.intro.published')}`
        : ` ${t('policyEditor.intro.draft')}`
  // Without review, a published policy stays published; admins switch it off from its page.
  // Until the setting is known, don't offer to unpublish one either.
  const canSaveDraft = !(isPublished && reviewEnabled !== true)
  const unavailableMessage = canSaveDraft
    ? t(policy?.status === 'pending' ? 'policyEditor.unavailable.withDraftPending' : 'policyEditor.unavailable.withDraft')
    : t('policyEditor.unavailable.noSave')
  const primaryContent = submitsForApproval ? <>{t('policyDetail.decision.submit.title')}<Send size={14} /></> : isPublished ? <>{t('policyEditor.saveChanges')}<Save size={14} /></> : <>{t('policyEditor.publish')}<Check size={14} /></>
  const primaryBusyLabel = submitsForApproval ? t('policyEditor.submitting') : isPublished ? t('policyDetail.common.saving') : t('policyEditor.publishing')

  const todayKey = toDateKey(new Date())
  const rangeDays = effectiveFrom && effectiveUntil ? daysInRange(effectiveFrom, effectiveUntil) : 0
  const daysLeft = effectiveUntil ? Math.max(0, daysInRange(todayKey, effectiveUntil)) : 0
  const timingSummary = duration === 'permanent'
    ? t('policyEditor.timing.permanent')
    : effectiveFrom && effectiveUntil
      ? effectiveFrom > todayKey
        ? t('policyEditor.timing.scheduled', { from: formatDateKey(effectiveFrom), until: formatDateKey(effectiveUntil), days: dayCountLabel(rangeDays) })
        : t('policyEditor.timing.until', { until: formatDateKey(effectiveUntil), days: dayCountLabel(daysLeft) })
      : ''
  const summaryLimitReached = description.length >= POLICY_SUMMARY_MAX_LENGTH
  const summaryWarning = description.length >= POLICY_SUMMARY_WARNING_LENGTH
  const summaryCounter = summaryLimitReached
    ? t('policyEditor.summary.limitReachedCounter', { max: POLICY_SUMMARY_MAX_LENGTH })
    : `${description.length} / ${POLICY_SUMMARY_MAX_LENGTH}`
  const dateError = errors.effectiveFrom || errors.effectiveUntil
  const dateDescribedBy = dateError ? 'policy-effective-error' : undefined

  return <><Dialog open={open} onOpenChange={handleOpenChange}><DialogContent className={`policy-dialog policy-editor-dialog ${bodyScrolled ? 'is-scrolled' : ''}`} overlayClassName="policy-dialog-overlay">
    <span className="policy-dialog-handle" aria-hidden="true" data-sheet-grab="" />
    <DialogHeader className="policy-dialog-header">
      <DialogTitle>{copyOf ? t('policyEditor.title.duplicate') : policy ? t('policyEditor.title.update') : t('policyEditor.title.create')}</DialogTitle>
      <DialogDescription>{copyOf ? t('policyEditor.desc.duplicate') : isStarterDraft ? t('policyEditor.desc.starter') : `${t('policyEditor.desc.define')}${intro}`}</DialogDescription>
    </DialogHeader>
    <form ref={formRef} className="policy-dialog-form" onSubmit={(event) => void form.handleSubmit((values) => submit(values, saveStatus), focusFirstInvalid)(event)} noValidate>
      <ScrollArea className="policy-dialog-scroll" viewportClassName="policy-dialog-body" viewportRef={bodyRef} viewportProps={{ onScroll: (event) => setBodyScrolled(event.currentTarget.scrollTop > 0) }}>
        <FieldGroup className="policy-fields">
          {notice && <p className="policy-approval-notice"><Info aria-hidden="true" />{notice}</p>}
          <Controller control={form.control} name="name" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}>
            <div className="policy-field-head">
              <FieldLabel htmlFor={field.name}>{t('policyEditor.name')}</FieldLabel>
              {nameValue.length >= POLICY_NAME_COUNTER_FROM && <span className={`summary-count ${nameValue.length >= POLICY_NAME_MAX_LENGTH ? 'is-limit' : 'is-warning'}`} aria-hidden="true">{nameValue.length} / {POLICY_NAME_MAX_LENGTH}</span>}
            </div>
            <Input {...field} id={field.name} aria-invalid={fieldState.invalid} placeholder={t('policyEditor.namePlaceholder')} autoComplete="off" maxLength={POLICY_NAME_MAX_LENGTH} />
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>} />

          <Controller control={form.control} name="description" render={({ field, fieldState }) => <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={field.name}>{t('policyEditor.summaryLabel')} <span className="optional-label">{t('policyDetail.page.optional')}</span></FieldLabel>
            <Textarea
              {...field}
              ref={summaryRef}
              id={field.name}
              rows={6}
              maxLength={POLICY_SUMMARY_MAX_LENGTH}
              placeholder={t('policyEditor.summaryPlaceholder')}
              aria-invalid={fieldState.invalid}
              aria-describedby="policy-summary-help policy-summary-count"
              onChange={(event) => handleSummaryChange(event, field.onChange)}
              onPaste={(event) => handleSummaryPaste(event, field.onChange)}
            />
            <div className="summary-meta">
              {pasteShortened
                ? <p className="summary-paste-notice" role="status">{t('policyEditor.pasteShortened', { max: POLICY_SUMMARY_MAX_LENGTH })}</p>
                : <p className="summary-help" id="policy-summary-help">{t('policyEditor.summaryHelp')}</p>}
              <span className={`summary-count ${summaryLimitReached ? 'is-limit' : summaryWarning ? 'is-warning' : ''}`} aria-hidden="true">{summaryCounter}</span>
            </div>
            <span className="sr-only" id="policy-summary-count">{t('policyEditor.summaryCountSr', { n: description.length, max: POLICY_SUMMARY_MAX_LENGTH })}</span>
            <span className="sr-only" aria-live="polite">{summaryAnnouncement}</span>
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>} />

          {/* Side by side on a wide screen; elsewhere the wrapper has no box of its own. */}
          <div className="policy-field-pair">
            <Field>
              <div className="policy-field-head">
                <span className="policy-field-label" id="policy-severity-label">{t('policyDetail.spine.severity')}</span>
              </div>
              <div className="policy-severity-options" role="radiogroup" aria-labelledby="policy-severity-label" aria-describedby="policy-severity-help">
                {POLICY_SEVERITIES.map((value) => (
                  <label key={value} className={`policy-severity-option ${severity === value ? 'is-selected' : ''}`}>
                    <input type="radio" name="policy-severity" value={value} checked={severity === value} onChange={() => form.setValue('severity', value, { shouldDirty: true })} />
                    {severityLabel[value]}
                  </label>
                ))}
              </div>
              <FieldDescription id="policy-severity-help">{t('policyEditor.severityHelp')}</FieldDescription>
            </Field>
            <Field aria-labelledby="policy-labels-label">
              <div className="policy-field-head">
                <span className="policy-field-label" id="policy-labels-label">{t('labels.title')} <span className="optional-label">{t('policyDetail.page.optional')}</span></span>
                <HelpTip label={t('policyEditor.labelsHelpLabel')}>
                  <p><strong>{t('labels.title')}</strong> {t('policyEditor.labelsHelp')}</p>
                </HelpTip>
              </div>
              <div className="label-select-row">
                <button ref={labelTriggerRef} type="button" className="label-select-trigger" aria-haspopup="dialog" aria-expanded={labelDialogOpen} onClick={() => { setLabelSearch(''); setLabelDialogOpen(true) }}>
                  <span className="label-select-value">{currentLabels.length ? oneSpelling(currentLabels).map((label) => <PolicyLabelBadge label={label} className="label-select-chip" key={label} />) : <span className="label-none">{t('policyEditor.chooseLabels')}</span>}</span>
                  <ChevronDown aria-hidden="true" />
                </button>
                <Button type="button" variant="outline" size="icon" className="label-settings-button" aria-label={t('policyEditor.manageLabels')} title={t('policyEditor.manageLabels')} onClick={() => navigate('/labels')}><Settings2 /></Button>
              </div>
              <FieldDescription>{t('policyEditor.pickLabels')}</FieldDescription>
              {shownLabelError && <FieldError>{shownLabelError}</FieldError>}
            </Field>
          </div>

          <Field>
            <div className="policy-field-head">
              <span className="policy-field-label" id="policy-timing-label">{t('policyDetail.spine.whenItApplies')}</span>
              <HelpTip label={t('policyEditor.timingHelpLabel')}>
                <p>{t('policyDetail.spine.appliesHelpText')}</p>
              </HelpTip>
            </div>
            <div className="policy-timing-options" role="radiogroup" aria-labelledby="policy-timing-label">
              <div className={`policy-timing-option ${duration === 'permanent' ? 'is-selected' : ''}`}>
                <input id="policy-duration-permanent" type="radio" name="policy-duration" value="permanent" checked={duration === 'permanent'} onChange={() => form.setValue('duration', 'permanent', { shouldDirty: true, shouldValidate: true })} />
                <label htmlFor="policy-duration-permanent" className="policy-timing-content">
                  <span className="policy-timing-title">{t('status.view.appliesAlways')}</span>
                  <span className="policy-timing-description">{t('policyEditor.fromPublishingDesc')}</span>
                </label>
              </div>
              <div className={`policy-timing-option ${duration === 'range' ? 'is-selected' : ''}`}>
                <input id="policy-duration-range" type="radio" name="policy-duration" value="range" checked={duration === 'range'} onChange={() => form.setValue('duration', 'range', { shouldDirty: true, shouldValidate: false })} />
                <div className="policy-timing-content">
                  <label htmlFor="policy-duration-range">
                    <span className="policy-timing-title">{t('policyEditor.betweenDates')}</span>
                    <span className="policy-timing-description">{t('policyEditor.betweenDatesDesc')}</span>
                  </label>
                  <div className={`policy-date-reveal ${duration === 'range' ? 'is-open' : ''}`}>
                    <div className="policy-date-reveal-inner">
                      <DateRangePicker
                        id="policy-effective-range"
                        from={effectiveFrom}
                        until={effectiveUntil}
                        invalid={Boolean(dateError)}
                        describedBy={dateDescribedBy}
                        onChange={(from, until) => {
                          const complete = Boolean(from && until)
                          form.setValue('effectiveFrom', from, { shouldDirty: true, shouldValidate: complete })
                          form.setValue('effectiveUntil', until, { shouldDirty: true, shouldValidate: complete })
                        }}
                      />
                      {dateError && <FieldError id="policy-effective-error" errors={[errors.effectiveFrom, errors.effectiveUntil]} />}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            {timingSummary && <p className="policy-timing-summary" id="policy-timing-summary" aria-live="polite">{timingSummary}</p>}
          </Field>
        </FieldGroup>
        {conflictMessage && <div className="policy-approval-notice items-center mt-4" role="alert"><TriangleAlert aria-hidden="true" /><span className="min-w-0 flex-1">{conflictMessage} {t('policyEditor.changesKept')}</span>{policy && onReloadLatest && <Button type="button" variant="outline" size="sm" disabled={isReloading} onClick={() => void loadLatest()}>{isReloading ? t('policyEditor.loading') : t('policyEditor.loadLatest')}</Button>}</div>}
        {!isDraftOnly && reviewStatus === 'unavailable' && <SettingsUnavailableNotice id="policy-settings-unavailable" className="mt-4" message={unavailableMessage} onRetry={() => void refetchSettings()} />}
      </ScrollArea>
      {saveError && <FieldError className="px-6 pt-3">{saveError}</FieldError>}
      <DialogFooter className="policy-dialog-footer">
        <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>{tCommon('actions.cancel')}</Button>
        {isDraftOnly
          ? <Button type="submit" disabled={savingAs !== null} className="dialog-submit"><ButtonSpinner active={savingAs === 'draft'} />{savingAs === 'draft' ? t('policyDetail.common.saving') : t('policyEditor.saveAsDraft')}</Button>
          : <>
              {canSaveDraft && <Button type="button" variant="outline" disabled={savingAs !== null} onClick={(event) => void form.handleSubmit((values) => submit(values, 'draft'), focusFirstInvalid)(event)}><ButtonSpinner active={savingAs === 'draft'} />{savingAs === 'draft' ? t('policyDetail.common.saving') : t('policyEditor.saveAsDraft')}</Button>}
              <Button type="submit" disabled={savingAs !== null || reviewStatus !== 'ready'} aria-describedby={reviewStatus === 'unavailable' ? 'policy-settings-unavailable' : undefined} className="dialog-submit"><ButtonSpinner active={(savingAs !== null && savingAs !== 'draft') || reviewStatus === 'loading'} />{savingAs !== null && savingAs !== 'draft' ? primaryBusyLabel : reviewStatus === 'loading' ? t('policyEditor.checking') : primaryContent}</Button>
            </>}
      </DialogFooter>
    </form>
  </DialogContent></Dialog>
  <AlertDialog open={confirmDiscardOpen || blocker.state === 'blocked'} onOpenChange={(nextOpen) => { if (!nextOpen) keepEditing() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{copyOf ? t('policyEditor.discardCopyTitle') : t('policyEditor.discardTitle')}</AlertDialogTitle>
        {!copyOf && <AlertDialogDescription>{t('policyEditor.discardBody')}</AlertDialogDescription>}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('labels.leave.keepEditing')}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={discardChanges}>{copyOf ? t('policyEditor.discard') : t('labels.leave.discard')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
  <Dialog open={labelDialogOpen} onOpenChange={(nextOpen) => { setLabelDialogOpen(nextOpen); if (!nextOpen) { setLabelSearch(''); setActiveLabelOption('') } }}><DialogContent className="label-picker-dialog" finalFocus={labelTriggerRef}><DialogHeader><DialogTitle>{t('policyEditor.chooseLabels')}</DialogTitle><DialogDescription>{t('policyEditor.pickerDesc')}</DialogDescription></DialogHeader><Command className="label-command" label={t('policyEditor.pickerCommand')} shouldFilter value={activeLabelOption} onValueChange={setActiveLabelOption}><label className="label-picker-search"><Search aria-hidden="true" /><Command.Input value={labelSearch} onValueChange={setLabelSearch} placeholder={t('policyEditor.pickerSearchPlaceholder')} aria-label={t('labels.page.search')} /></label><ScrollArea className="label-picker-scroll" viewportClassName="label-picker-viewport"><Command.List className="label-picker-options"><Command.Empty className="label-picker-no-results">{labels.length ? t('policyFilter.noLabelMatch') : t('policyEditor.pickerEmpty')}</Command.Empty><Command.Group>{pickerLabels.map((label) => { const selected = currentLabels.some((other) => labelNameKey(other) === labelNameKey(label)); const record = labelRecords.find((other) => other.name === label); return <Command.Item value={label} key={label} aria-pressed={selected} onSelect={() => toggleLabel(label)} className="label-picker-option"><span className={`label-picker-check ${selected ? 'is-selected' : ''}`}>{selected && <Check aria-hidden="true" />}</span><LabelDot name={label} color={record?.color} /><span className="label-picker-text"><span>{label}</span>{record?.description && <small>{record.description}</small>}</span></Command.Item> })}</Command.Group></Command.List></ScrollArea><div className="label-picker-keyboard"><span><kbd><ArrowUp /></kbd><kbd><ArrowDown /></kbd> {t('policyEditor.navigate')}</span><span><kbd><CornerDownLeft /></kbd> {t('policyEditor.toggle')}</span><kbd>ESC</kbd></div></Command><DialogFooter className="label-picker-footer"><span>{t('policyEditor.selectedCount', { n: oneSpelling(currentLabels).length })}</span><Button type="button" onClick={() => setLabelDialogOpen(false)}>{t('policyEditor.done')}</Button></DialogFooter></DialogContent></Dialog></>
}
