/** What still has to be filled in before there are files to preview. */
import i18n from '../i18n/index.ts'

const tr = (key: string, opts?: Record<string, unknown>) =>
  (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`reviews:scannerSetup.${key}`, { ...(opts ?? {}), lng: i18n.language })

export type MissingChoice = {
  title: string
  description: string
  /** A folder being typed keeps the last files on screen; an empty list does not. */
  keepFiles: boolean
}

export function missingChoice(skills: string[], knowledge: string[], invalid: boolean, version: string | null): MissingChoice | null {
  const noSkills = !skills.some(Boolean)
  const noKnowledge = !knowledge.some(Boolean)
  if (noSkills || noKnowledge) {
    const what = noSkills && noKnowledge ? tr('missing.both') : noSkills ? tr('missing.skill') : tr('missing.knowledge')
    return { title: tr('missing.addTitle', { what }), description: tr('missing.addBody'), keepFiles: false }
  }
  if (invalid) return { title: tr('missing.fixTitle'), description: tr('missing.fixBody'), keepFiles: true }
  if (version === null) return { title: tr('missing.versionTitle'), description: tr('missing.versionBody'), keepFiles: false }
  return null
}
