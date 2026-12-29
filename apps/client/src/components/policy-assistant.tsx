import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ArrowUp, Check, ClipboardCheck, FileText, Plus, RotateCcw, Sparkles, WandSparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { SectionHeading } from '@/components/app-shell'
import { generateMockPolicy } from '@/libs/policy-assistant'
import { BRAND } from '@/constants/brand'
import type { Policy, PolicyDraftInput } from '@/libs/policies'

const MIN_POLICY_NAME_LENGTH = 3
type PromptValues = { prompt: string }
const SUGGESTIONS = ['assistant.suggestions.incidents', 'assistant.suggestions.accessibleUi', 'assistant.suggestions.customerData'] as const

export function PolicyAssistant({ onSave }: { onSave: (input: PolicyDraftInput) => Promise<Policy> }) {
  const { t, i18n } = useTranslation('policies')
  const promptSchema = z.object({ prompt: z.string().trim().min(12, t('assistant.validation.min')).max(1200, t('assistant.validation.max')) })
  const [lastPrompt, setLastPrompt] = useState('')
  const [draft, setDraft] = useState<PolicyDraftInput | null>(null)
  const [saved, setSaved] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const form = useForm<PromptValues>({ resolver: zodResolver(promptSchema), defaultValues: { prompt: '' }, mode: 'onSubmit' })

  function generate(values: PromptValues) {
    setLastPrompt(values.prompt.trim())
    setDraft(generateMockPolicy(values.prompt, i18n.language))
    setSaved(false)
  }

  async function addPolicy() {
    if (!draft || isSaving) return
    const name = draft.name.trim()
    const description = draft.description.trim()
    if (name.length < MIN_POLICY_NAME_LENGTH || !description) return
    setIsSaving(true)
    try {
      await onSave({ ...draft, name, description })
      setSaved(true)
      setDraft(null)
      setLastPrompt('')
      form.reset()
    } catch (cause) {
      toast.error(t('assistant.addFailed'), { description: cause instanceof Error ? cause.message : t('assistant.pleaseTryAgain') })
    } finally { setIsSaving(false) }
  }

  const nameTooShort = Boolean(draft && draft.name.trim().length < MIN_POLICY_NAME_LENGTH)

  return <>
    <SectionHeading eyebrow={t('assistant.eyebrow')} title={t('assistant.title')} description={t('assistant.description')} />
    <div className="assistant-workspace">
      <section className="chat-column">
        <div className="chat-toolbar"><span className="assistant-avatar"><Sparkles size={16} /></span><div><strong>{t('assistant.chat.title')}</strong><span><i /> {t('assistant.chat.ready')}</span></div><Badge className="preview-badge">{t('assistant.chat.localPreview')}</Badge></div>
        <div className="chat-history" aria-live="polite">
          <div className="assistant-message"><span className="assistant-message-avatar"><WandSparkles size={14} /></span><div><p>{t('assistant.chat.greeting')}</p><small>{t('assistant.chat.byline', { brand: BRAND.name })}</small></div></div>
          {lastPrompt && <div className="user-message"><p>{lastPrompt}</p></div>}
          {draft && <div className="assistant-message generated-message"><span className="assistant-message-avatar"><Sparkles size={14} /></span><div className="generated-content"><div className="generated-intro"><strong>{t('assistant.generated.introTitle')}</strong><span>{t('assistant.generated.introBody')}</span></div>
            <Card className="generated-card"><CardContent><div className="generated-label"><FileText size={14} /> {t('assistant.generated.label')} <span className="draft-status">{t('assistant.generated.editable')}</span></div><label className="draft-field-label">{t('assistant.generated.nameLabel')}<input value={draft.name} maxLength={80} aria-invalid={nameTooShort} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />{nameTooShort && <span className="text-xs font-normal text-destructive" role="alert">{t('assistant.generated.nameTooShort')}</span>}</label><label className="draft-field-label">{t('assistant.generated.summaryLabel')}<textarea rows={4} maxLength={500} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
              <div className="draft-actions"><Button className="primary-action" disabled={isSaving || nameTooShort || !draft.description.trim()} onClick={() => void addPolicy()}><Plus size={15} /> {isSaving ? t('assistant.generated.adding') : t('assistant.generated.add')}</Button><Button variant="ghost" onClick={() => { setDraft(null); setLastPrompt(''); setSaved(false); form.reset() }}><RotateCcw size={14} /> {t('assistant.generated.startOver')}</Button></div>
            </CardContent></Card><small className="assistant-disclaimer">{t('assistant.generated.disclaimer')}</small></div></div>}
          {saved && <div className="assistant-message saved-message"><span className="assistant-message-avatar"><Check size={14} /></span><p>{t('assistant.saved')}</p></div>}
        </div>
        <form className="chat-composer" onSubmit={form.handleSubmit(generate)} noValidate><Textarea {...form.register('prompt')} rows={3} placeholder={t('assistant.composer.placeholder')} aria-label={t('assistant.composer.aria')} /><div className="composer-footer"><span className={form.formState.errors.prompt ? 'is-error' : undefined} role={form.formState.errors.prompt ? 'alert' : undefined}>{form.formState.errors.prompt?.message || t('assistant.composer.helper')}</span><Button type="submit" aria-label={t('assistant.composer.generate')} disabled={form.formState.isSubmitting}><ArrowUp size={16} /></Button></div></form>
        <p className="chat-disclaimer">{t('assistant.disclaimer')}</p>
      </section>
      <aside className="assistant-rail"><Card className="assistant-help-card"><CardContent><p className="section-eyebrow">{t('assistant.rail.eyebrow')}</p><h2>{t('assistant.rail.title')}</h2><p className="rail-description">{t('assistant.rail.description')}</p><div className="prompt-check"><span><Check size={12} /></span>{t('assistant.rail.checkWho')}</div><div className="prompt-check"><span><Check size={12} /></span>{t('assistant.rail.checkPrevent')}</div><div className="prompt-check"><span><Check size={12} /></span>{t('assistant.rail.checkGood')}</div></CardContent></Card>
        <Card className="suggestion-card"><CardContent><p className="section-eyebrow">{t('assistant.rail.starters')}</p>{SUGGESTIONS.map((key) => { const text = t(key); return <button className="suggestion-button" key={key} onClick={() => { form.setValue('prompt', text, { shouldValidate: false }); document.querySelector<HTMLTextAreaElement>('.chat-composer textarea')?.focus() }}>{text}<ArrowUp size={13} /></button> })}</CardContent></Card>
        <div className="preview-note"><ClipboardCheck size={15} /><span><strong>{t('assistant.rail.noteTitle')}</strong> {t('assistant.rail.noteBody')}</span></div>
      </aside>
    </div>
  </>
}
