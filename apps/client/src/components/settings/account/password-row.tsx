import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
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
import { useFocusInOnOpen } from '@/components/settings/use-focus-in-on-open'
import { useAuthMutations } from '@/libs/auth/hooks'
import { isPasswordWithinByteLimit, MIN_PASSWORD_LENGTH, PASSWORD_BYTE_LIMIT_MESSAGE } from '@/libs/auth/password'
import { isSignInRateLimited, signInRetryText } from '@/libs/auth/rate-limit'
import '@/components/settings/settings-button.css'

const tr = (key: string, options?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string)(`settings:accountSettings.${key}`, { ...(options ?? {}), lng: i18n.language })

function makePasswordSchema() {
  return z.object({
    currentPassword: z.string().min(1, tr('passwordCurrentRequired')),
    newPassword: z.string()
      .min(MIN_PASSWORD_LENGTH, tr('passwordNewMin'))
      .refine(isPasswordWithinByteLimit, PASSWORD_BYTE_LIMIT_MESSAGE),
    confirmPassword: z.string().min(1, tr('passwordConfirmRequired')),
  }).superRefine((values, ctx) => {
    if (values.newPassword && values.newPassword === values.currentPassword) {
      ctx.addIssue({ code: 'custom', path: ['newPassword'], message: tr('passwordReused') })
    }
    if (values.confirmPassword && values.confirmPassword !== values.newPassword) {
      ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: tr('passwordsDontMatch') })
    }
  })
}
type PasswordValues = z.infer<ReturnType<typeof makePasswordSchema>>

type ServerError = { title: string; body: string }
type ServerField = 'currentPassword' | 'newPassword' | null

function describeServerError(cause: unknown): { error: ServerError; field: ServerField } {
  // The change endpoint proves the current password like a sign-in, so the same 429 protects
  // it; the wait comes from Retry-After when the server sent one.
  if (isSignInRateLimited(cause)) {
    return {
      error: { title: tr('passwordTooManyTitle'), body: tr('passwordTooManyBody', { retry: signInRetryText(cause) }) },
      field: 'currentPassword',
    }
  }
  const message = cause instanceof Error ? cause.message : ''
  if (/current password is incorrect/i.test(message)) {
    return { error: { title: tr('passwordCurrentWrongTitle'), body: tr('passwordCurrentWrongBody') }, field: 'currentPassword' }
  }
  if (/new password must be different/i.test(message)) {
    return { error: { title: tr('passwordNewDifferentTitle'), body: tr('passwordNewDifferentBody') }, field: 'newPassword' }
  }
  return { error: { title: tr('passwordUpdateFailedTitle'), body: tr('passwordUpdateFailedBody', { message: message || tr('passwordUpdateFailedFallback') }) }, field: null }
}

export function PasswordRow({ onDirtyChange, onChanged }: { onDirtyChange: (dirty: boolean) => void; onChanged: () => void }) {
  const { t } = useTranslation('settings')
  const { changePassword } = useAuthMutations()
  const [open, setOpen] = useState(false)
  const [showIdle, setShowIdle] = useState(true)
  const [updating, setUpdating] = useState(false)
  const [serverError, setServerError] = useState<ServerError | null>(null)
  const [serverField, setServerField] = useState<ServerField>(null)
  const [visible, setVisible] = useState({ current: false, next: false, confirm: false })
  const closeTimer = useRef<number | undefined>(undefined)
  const shouldFocusTrigger = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const form = useForm<PasswordValues>({
    resolver: zodResolver(makePasswordSchema()),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    mode: 'onSubmit',
  })
  const { errors } = useFormState({ control: form.control })
  const watched = useWatch({ control: form.control })
  const hasValues = Boolean(watched.currentPassword || watched.newPassword || watched.confirmPassword)

  useEffect(() => { onDirtyChange(open && hasValues) }, [open, hasValues, onDirtyChange])
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])
  useFocusInOnOpen(open, formRef, 'password-current')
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
      toast.success(t('accountSettings.passwordUpdated'))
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

  return <SettingsRow rowId="password" label={t('accountSettings.passwordLabel')} help={t('accountSettings.passwordHelp')} wide={open}>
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
        >{t('accountSettings.changePassword')}</Button>
      </div>}
      <CollapsibleContent id="account-password-panel" className="settings-password-panel">
        <form ref={formRef} className="settings-password-form" onSubmit={(event) => void form.handleSubmit(submit)(event)} onKeyDown={onFormKeyDown} noValidate>
          {serverError && <div id="password-server-error" role="alert" className="settings-form-alert">
            <strong>{serverError.title}</strong>{' '}
            <span>{serverError.body}</span>
          </div>}
          <div className="settings-password-field">
            <label htmlFor="password-current">{t('accountSettings.currentPassword')}</label>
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
                  aria-label={visible.current ? t('accountSettings.hideCurrentPassword') : t('accountSettings.showCurrentPassword')}
                  aria-pressed={visible.current}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, current: !current.current }))}
                />}>
                  {visible.current ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.current ? t('accountSettings.hidePassword') : t('accountSettings.showPassword')}</TooltipContent>
              </Tooltip>
            </div>
            {errors.currentPassword && <p id="password-current-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.currentPassword.message}</p>}
          </div>
          <div className="settings-password-field">
            <label htmlFor="password-new">{t('accountSettings.newPassword')}</label>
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
                  aria-label={visible.next ? t('accountSettings.hideNewPassword') : t('accountSettings.showNewPassword')}
                  aria-pressed={visible.next}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, next: !current.next }))}
                />}>
                  {visible.next ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.next ? t('accountSettings.hidePassword') : t('accountSettings.showPassword')}</TooltipContent>
              </Tooltip>
            </div>
            <p id="password-new-help" className="settings-password-help">{t('accountSettings.passwordHint')}</p>
            {errors.newPassword && <p id="password-new-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.newPassword.message}</p>}
          </div>
          <div className="settings-password-field">
            <label htmlFor="password-confirm">{t('accountSettings.confirmPassword')}</label>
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
                  aria-label={visible.confirm ? t('accountSettings.hideConfirmPassword') : t('accountSettings.showConfirmPassword')}
                  aria-pressed={visible.confirm}
                  disabled={updating}
                  onClick={() => setVisible((current) => ({ ...current, confirm: !current.confirm }))}
                />}>
                  {visible.confirm ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </TooltipTrigger>
                <TooltipContent>{visible.confirm ? t('accountSettings.hidePassword') : t('accountSettings.showPassword')}</TooltipContent>
              </Tooltip>
            </div>
            {errors.confirmPassword && <p id="password-confirm-error" role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{errors.confirmPassword.message}</p>}
          </div>
          <div className="settings-password-actions">
            <Button type="button" variant="ghost" size="sm" className="settings-button settings-button-ghost" disabled={updating} onClick={() => closeForm(true)}>{t('accountSettings.cancel')}</Button>
            <Button type="submit" className="settings-button settings-button-primary" disabled={updating}>{updating ? t('accountSettings.updating') : t('accountSettings.updatePassword')}</Button>
          </div>
        </form>
      </CollapsibleContent>
    </Collapsible>
  </SettingsRow>
}
