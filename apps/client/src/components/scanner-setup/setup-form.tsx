import { useState } from 'react'
import { ArrowUpRight, GitPullRequest, LoaderCircle } from 'lucide-react'
import { ApiError } from '@/libs/api/client'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useTranslation } from 'react-i18next'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { folderProblems } from '@/libs/scanner-setup/folders'
import { useOpenSetupPullRequest, useSetupPreview } from '@/libs/scanner-setup/hooks'
import { missingChoice } from '@/libs/scanner-setup/missing'
import type { SetupPullRequest, SetupRepository, SetupSuggestions, SetupVersion } from '@/libs/scanner-setup'
import { FilePreview } from './file-preview'
import { FolderList } from './folder-list'
import { SetupProblem } from './setup-problem'

type Props = { repository: SetupRepository; branch: string; suggestions: SetupSuggestions; versions: SetupVersion[]; onOpened: (pullRequest: SetupPullRequest) => void }

const STEPS = 3

/** One page on desktop (choices left, files right); three short steps on a phone. */
export function SetupForm({ repository, branch, suggestions, versions, onOpened }: Props) {
  const { t } = useTranslation('reviews')
  const isMobile = useIsMobile()
  const [step, setStep] = useState(1)
  const [skills, setSkills] = useState(() => suggestions.skills.filter((item) => item.is_default).map((item) => item.glob))
  const [knowledge, setKnowledge] = useState(() => suggestions.knowledge.filter((item) => item.is_default).map((item) => item.glob))
  const latest = versions.find((item) => item.is_default) ?? versions[0]
  const [picked, setPicked] = useState<string | null>(null)
  const version = picked ?? latest?.version ?? null

  const skillProblems = folderProblems(skills)
  const knowledgeProblems = folderProblems(knowledge)
  const clean = (values: string[]) => values.filter(Boolean)
  const missing = missingChoice(skills, knowledge, skillProblems.size > 0 || knowledgeProblems.size > 0, version)
  const valid = missing === null
  const choices = { version, skills: clean(skills), knowledge: clean(knowledge), mode: 'pr' as const }
  const { preview, isLoading, isUpdating, error, failure, refetch } = useSetupPreview(repository, choices, valid)
  const { open, isOpening, error: openError, reset } = useOpenSetupPullRequest(repository)

  // A structured problem (such as too many workflow files) is explained in the recovery section, not beside the files.
  const structured = failure instanceof ApiError && Boolean(failure.code)
  // Only the files the person is looking at may be submitted: the preview must be of the current choices.
  const ready = valid && Boolean(preview) && !isUpdating && !error

  // An error from opening goes away when the choices change; a request in flight is never forgotten.
  const edit = () => { if (!isOpening) reset() }

  async function submit() {
    if (!ready) return
    reset()
    try { onOpened(await open(choices)) } catch { /* shown below */ }
  }

  const showFolders = !isMobile || step === 1
  const showVersion = !isMobile || step === 2
  const showReview = !isMobile || step === 3

  const folders = showFolders && <section aria-labelledby="folders-heading">
    <h2 id="folders-heading" className="text-[length:var(--type-lg)] font-semibold">{t('scannerSetup.form.whatScan')}</h2>
    <p className="mt-0.5 mb-4 text-muted-foreground">{t('scannerSetup.form.foundOn')} <code className="font-mono">{suggestions.default_branch}</code>{t('scannerSetup.form.foundOnAfter')}</p>
    <div className="flex flex-col gap-6">
      <FolderList kind="skill" heading={t('scannerSetup.form.skillFolders')} values={skills} problems={skillProblems} matches={preview?.skill_matches} disabled={isOpening} onChange={(next) => { edit(); setSkills(next) }} />
      <FolderList kind="knowledge" heading={t('scannerSetup.form.knowledgeFolders')} values={knowledge} problems={knowledgeProblems} matches={preview?.knowledge_matches} disabled={isOpening} onChange={(next) => { edit(); setKnowledge(next) }} />
    </div>
    {preview && preview.skills_outside.length > 0 && <p className="mt-4 text-[length:var(--type-sm)] text-muted-foreground">{t(preview.skills_outside.length === 1 ? 'scannerSetup.form.outsideOne' : 'scannerSetup.form.outsideOther', { count: preview.skills_outside.length })} <code className="font-mono [overflow-wrap:anywhere]">{preview.skills_outside.join(', ')}</code></p>}
    {suggestions.tree_truncated && <p className="mt-2 text-[length:var(--type-sm)] text-muted-foreground">{t('scannerSetup.form.treeTruncated')}</p>}
  </section>

  const versionPicker = showVersion && <section aria-labelledby="version-heading">
    <h2 id="version-heading" className="text-[length:var(--type-base)] font-semibold">{t('scannerSetup.form.scannerVersion')}</h2>
    <Select disabled={isOpening} value={version ?? undefined} onValueChange={(next) => { edit(); setPicked(next as string) }}>
      <SelectTrigger aria-label={t('scannerSetup.form.scannerVersion')} className="mt-2 w-full max-w-sm max-sm:h-11">
        <SelectValue>{version && <span>{version}{version === latest?.version && <span className="ml-2 text-muted-foreground">{t('scannerSetup.form.latest')}</span>}</span>}</SelectValue>
      </SelectTrigger>
      <SelectContent>{versions.map((item) => <SelectItem key={item.version} value={item.version}>{item.version}{item.is_default && ` · ${t('scannerSetup.form.latest')}`} · {item.pinned_sha.slice(0, 7)}</SelectItem>)}</SelectContent>
    </Select>
    <p className="mt-1.5 text-[length:var(--type-sm)] text-muted-foreground">{t('scannerSetup.form.pinnedNote')}</p>
  </section>

  const openIt = showReview && <section aria-labelledby="open-heading" className="flex flex-col gap-4">
    <h2 id="open-heading" className="text-[length:var(--type-lg)] font-semibold">{t('scannerSetup.form.openHeading')}</h2>
    <ul className="m-0 list-disc pl-5 leading-7 text-muted-foreground">
      <li>{t('scannerSetup.form.bulletBranchBefore')}<code className="font-mono">{branch}</code>{t('scannerSetup.form.bulletBranchMid')}<code className="font-mono">{suggestions.default_branch}</code>.</li>
      <li>{t('scannerSetup.form.bulletFiles')}</li>
      <li>{t('scannerSetup.form.bulletMerge')}</li>
    </ul>
    <p>{t('scannerSetup.form.typesafeBefore')} <a className="inline-flex items-center gap-0.5 underline" href="https://typesafe.ai/" target="_blank" rel="noreferrer">{t('scannerSetup.form.buyKey')}<ArrowUpRight aria-hidden="true" className="size-3.5" /></a>{t('scannerSetup.form.typesafeMid')}<code className="font-mono">TYPESAFE_API_KEY</code>{t('scannerSetup.form.typesafeAfter')}</p>
    <SetupProblem error={openError ?? (valid && structured ? failure : null)} files={preview?.files ?? []} onRetry={openError || !(valid && structured) ? undefined : () => void refetch()} />
    <div className="flex items-center gap-3">
      {isMobile && <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => setStep(2)}>{t('scannerSetup.form.back')}</Button>}
      <Button type="button" className="max-sm:h-11 max-sm:flex-1" disabled={!ready || isOpening} onClick={() => void submit()}>
        {isOpening ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <GitPullRequest aria-hidden="true" className="size-4" />}{t('scannerSetup.form.openPr')}
      </Button>
    </div>
  </section>

  const files = valid && structured && !preview ? null : <div className="md:sticky md:top-4"><FilePreview missing={missing} preview={preview} isLoading={isLoading} isUpdating={isUpdating} error={structured ? '' : error} onRetry={() => void refetch()} /></div>

  if (isMobile) return <div className="flex flex-col gap-6">
    <p className="text-[length:var(--type-sm)] text-muted-foreground">{t('scannerSetup.form.stepOf', { step, total: STEPS })}</p>
    {folders}{versionPicker}
    {showReview && files}
    {openIt}
    {step === 1 && missing && <p role="status" className="text-[length:var(--type-sm)] text-muted-foreground">{missing.title}.</p>}
    {step < STEPS && <div className="flex gap-3">
      {step > 1 && <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => setStep(step - 1)}>{t('scannerSetup.form.back')}</Button>}
      <Button type="button" className="max-sm:h-11 max-sm:flex-1" disabled={step === 1 && !valid} onClick={() => setStep(step + 1)}>{t('scannerSetup.form.next')}</Button>
    </div>}
  </div>

  return <div className="grid items-start gap-10 md:grid-cols-[minmax(0,32rem)_minmax(0,1fr)]">
    <div className="flex flex-col gap-8">{folders}<hr className="border-border" />{versionPicker}<hr className="border-border" />{openIt}</div>
    {files}
  </div>
}
