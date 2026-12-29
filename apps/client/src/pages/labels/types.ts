import type { PolicyLabel } from '@/libs/labels'
import type { Policy } from '@/libs/policies'
import i18n from '@/libs/i18n'

/** One label of the workspace with what the page knows about it. */
export type LabelEntry = {
  name: string
  /** Missing for a label that only exists on policies. */
  record?: PolicyLabel
  policies: Policy[]
}

/** How the address names a label: its record's id, or its name while it has no record. */
export const labelKey = (entry: LabelEntry) => entry.record?.id ?? entry.name

/** The server matches label names ignoring capitals. */
export const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()

export const policyCountText = (count: number, language?: string) => {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  return t(count === 1 ? 'labels.types.policyCountOne' : 'labels.types.policyCountMany', { n: count })
}

/** Thrown when another label already has the name a form asks for. */
export class DuplicateName extends Error {
  readonly existing: string

  constructor(existing: string) {
    super(i18n.t('policies:labels.types.alreadyExists', { name: existing }))
    this.existing = existing
  }
}
