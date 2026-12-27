import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useFormState, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { AlertCircle, Eye, EyeOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsRow } from '@/components/settings/settings-row'
import { useAuthMutations } from '@/libs/auth/hooks'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { isSignInRateLimited, signInRetryText } from '@/libs/auth/rate-limit'
import '@/components/settings/settings-button.css'

const passwordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: z.string()
    .min(MIN_PASSWORD_LENGTH, 'Use at least 8 characters.')
    .refine(isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE),
  confirmPassword: z.string().min(1, 'Re-enter your new password.'),
}).superRefine((values, ctx) => {
  if (values.newPassword && values.newPassword === values.currentPassword) {
    ctx.addIssue({ code: 'custom', path: ['newPassword'], message: "Choose a password you haven't used here." })
  }
  if (values.confirmPassword && values.confirmPassword !== values.newPassword) {
    ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: "Passwords don't match." })
  }
})
type PasswordValues = z.infer<typeof passwordSchema>

type ServerError = { title: string; body: string }
type ServerField = 'currentPassword' | 'newPassword' | null

function describeServerError(cause: unknown): { error: ServerError; field: ServerField } {
  // The change endpoint proves the current password like a sign-in, so the same 429 protects
  // it; the wait comes from Retry-After when the server sent one.
  if (isSignInRateLimited(cause)) {
    return {
      error: { title: 'Too many attempts.', body: `${signInRetryText(cause)} Nothing was changed.` },
      field: 'currentPassword',
    }
  }
  const message = cause instanceof Error ? cause.message : ''
  if (/current password is incorrect/i.test(message)) {
    return { error: { title: 'Current password is wrong.', body: 'Check it and try again. Nothing was changed.' }, field: 'currentPassword' }
  }
  if (/new password must be different/i.test(message)) {
    return { error: { title: 'New password must be different.', body: "Choose a password you haven't used here." }, field: 'newPassword' }
  }
  return { error: { title: "Couldn't update your password.", body: message || 'Check your connection and try again. Nothing was changed.' }, field: null }
}

export function PasswordRow({ onDirtyChange, onChanged }: { onDirtyChange: (dirty: boolean) => void; onChanged: () => void }) {
  const { changePassword } = useAuthMutations()
  const [open, setOpen] = useState(false)
  const [showIdle, setShowIdle] = useState(true)
  const [updating, setUpdating] = useState(false)
  const [serverError, setServerError] = useState<ServerError | null>(null)
  const [serverField, setServerField] = useState<ServerField>(null)
  const [visible, setVisible] = useState({ current: false, next: false, confirm: false })
  const closeTimer = useRef<number | undefined>(undefined)
  const shouldFocusTrigger = useRef(false)
  const form = useForm<PasswordValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    mode: 'onSubmit',
  })
  const { errors } = useFormState({ control: form.control })
  const watched = useWatch({ control: form.control })
  const hasValues = Boolean(watched.currentPassword || watched.newPassword || watched.confirmPassword)

  useEffect(() => { onDirtyChange(open && hasValues) }, [open, hasValues, onDirtyChange])
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])
  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => document.getElementById('password-current')?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [open])
  useEffect(() => {
    if (open || !showIdle || !shouldFocusTrigger.current) return
    shouldFocusTrigger.current = false
    document.getElementById('account-password-trigger')?.focus()
  }, [open, showIdle])

  function openForm() {
    window.clearTimeout(closeTimer.current)
    shouldFocusTrigger.current = false
    setServerError(null)
    setServerField(null)
    setShowIdle(false)
    setOpen(true)
  }

  function closeForm(returnFocus = true) {
    setOpen(false)
    form.reset()
    form.clearErrors()
    setServerError(null)
    setServerField(null)
    setVisible({ current: false, next: false, confirm: false })
    shouldFocusTrigger.current = returnFocus
    window.clearTimeout(closeTimer.current)
    const instant = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    closeTimer.current = window.setTimeout(() => setShowIdle(true), instant ? 0 : 120)
  }

  function clearServerError() {
    if (!serverError && !serverField) return
    setServerError(null)
    setServerField(null)
  }

  async function submit(values: PasswordValues) {
    setServerError(null)
    setServerField(null)
    setUpdating(true)
    try {
      await changePassword(values.currentPassword, values.newPassword)
      toast.success('Password updated')
      onChanged()
      closeForm(true)
    } catch (cause) {
      const { error, field } = describeServerError(cause)
      setServerError(error)
      setServerField(field)
    } finally {
      setUpdating(false)
    }
  }

  function onFormKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Escape' || updating) return
    event.preventDefault()
    event.stopPropagation()
    closeForm(true)
  }

  const currentReg = form.register('currentPassword')
  const nextReg = form.register('newPassword')
  const confirmReg = form.register('confirmPassword')

  const currentDescribedBy = [
    errors.currentPassword ? 'password-current-error' : '',
    serverField === 'currentPassword' && serverError ? 'password-server-error' : '',
  ].filter(Boolean).join(' ') || undefined
  const nextDescribedBy = [
    'password-new-help',
    errors.newPassword ? 'password-new-error' : '',
    serverField === 'newPassword' && serverError ? 'password-server-error' : '',
  ].filter(Boolean).join(' ')
  const confirmDescribedBy = errors.confirmPassword ? 'password-confirm-error' : undefined

  return <SettingsRow rowId="password" label="Password" help="Changing it keeps you signed in here and signs out your other devices." wide={open}>
    <Collapsible open={open} onOpenChange={(next) => { if (next) openForm(); else closeForm(true) }} className="settings-password-collapsible">
      {showIdle && !open && <div className="settings-password-idle">
        <span className="settings-password-mask" aria-hidden="true">••••••••</span>
        <Button
          type="button"
          id="account-password-trigger"
          variant="outline"
          size="sm"
          className="settings-button settings-button-secondary settings-button-sm"
          aria-expanded={open}
          aria-controls="account-password-panel"
          onClick={openForm}
        >Change password</Button>
      </div>}
      <CollapsibleContent id="account-password-panel" className="settings-password-panel">
        <form className="settings-password-form" onSubmit={(event) => void form.handleSubmit(submit)(event)} onKeyDown={onFormKeyDown} noValidate>
          {serverError && <div id="password-server-error" role="alert" className="settings-form-alert">
            <strong>{serverError.title}</strong>{' '}
            <span>{serverError.body}</span>
          </div>}
          <div className="settings-password-field">
            <label htmlFor="password-current">Current password</label>
            <div className="settings-password-input">
              <Input
                {...currentReg}
                id="password-current"
                className="settings-input"
                type={visible.current ? 'text' : 'password'}
                autoComplete="current-password"
                disabled={updating}
                aria-invalid={Boolean(errors.currentPassword) || serverField === 'currentPassword' || undefined}
                aria-describedby={currentDescribedBy}
                onChange={(event) => { currentReg.onChange(event); clearServerError() }}
              />
              <Tooltip>
                <TooltipTrigger render={<button
                  type="button"
                  className="settings-password-toggle"
                  aria-label={visible.current ? 'Hide current password' : 'Show current password'}
                  aria-pressed={visible.current}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, current: !current.current }))}
                />}>
                  {visible.current ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.current ? 'Hide password' : 'Show password'}</TooltipContent>
              </Tooltip>
            </div>
            {errors.currentPassword && <p id="password-current-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.currentPassword.message}</p>}
          </div>
          <div className="settings-password-field">
            <label htmlFor="password-new">New password</label>
            <div className="settings-password-input">
              <Input
                {...nextReg}
                id="password-new"
                className="settings-input"
                type={visible.next ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={updating}
                aria-invalid={Boolean(errors.newPassword) || serverField === 'newPassword' || undefined}
                aria-describedby={nextDescribedBy}
                onChange={(event) => { nextReg.onChange(event); clearServerError() }}
              />
              <Tooltip>
                <TooltipTrigger render={<button
                  type="button"
                  className="settings-password-toggle"
                  aria-label={visible.next ? 'Hide new password' : 'Show new password'}
                  aria-pressed={visible.next}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, next: !current.next }))}
                />}>
                  {visible.next ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.next ? 'Hide password' : 'Show password'}</TooltipContent>
              </Tooltip>
            </div>
            <p id="password-new-help" className="settings-password-help">At least 8 characters.</p>
            {errors.newPassword && <p id="password-new-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.newPassword.message}</p>}
          </div>
          <div className="settings-password-field">
            <label htmlFor="password-confirm">Confirm new password</label>
            <div className="settings-password-input">
              <Input
                {...confirmReg}
                id="password-confirm"
                className="settings-input"
                type={visible.confirm ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={updating}
                aria-invalid={Boolean(errors.confirmPassword) || undefined}
                aria-describedby={confirmDescribedBy}
                onChange={(event) => { confirmReg.onChange(event); clearServerError() }}
              />
              <Tooltip>
                <TooltipTrigger render={<button
                  type="button"
                  className="settings-password-toggle"
                  aria-label={visible.confirm ? 'Hide confirm new password' : 'Show confirm new password'}
                  aria-pressed={visible.confirm}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, confirm: !current.confirm }))}
                />}>
                  {visible.confirm ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.confirm ? 'Hide password' : 'Show password'}</TooltipContent>
              </Tooltip>
            </div>
            {errors.confirmPassword && <p id="password-confirm-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.confirmPassword.message}</p>}
          </div>
          <div className="settings-password-actions">
            <Button type="button" variant="ghost" size="sm" className="settings-button settings-button-ghost" disabled={updating} onClick={() => closeForm(true)}>Cancel</Button>
            <Button type="submit" className="settings-button settings-button-primary" disabled={updating}>{updating ? 'Updating…' : 'Update password'}</Button>
          </div>
        </form>
      </CollapsibleContent>
    </Collapsible>
  </SettingsRow>
}
