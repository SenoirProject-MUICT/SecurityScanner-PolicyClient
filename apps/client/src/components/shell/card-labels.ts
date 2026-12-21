import type { SetupCardModel } from '@/components/shell/setup-card'
import type { useUpdateCard, UpdateCardKind } from '@/libs/shell-cards/use-update-card'

type UpdateModel = ReturnType<typeof useUpdateCard> & { kind: UpdateCardKind }

export const SETUP_STEPS = {
  policy: { title: 'Write your first policy', detail: 'A rule your team agrees to follow.', count: '1 of 3 done', short: '1 of 3', action: 'Create policy', link: 'Use an example' },
  team: { title: 'Invite your team', detail: '', count: '2 of 3 done', short: '2 of 3', action: 'Invite people', link: '' },
} as const

/** Moves focus to the profile button once a card has gone, so keyboard users are not left on nothing. */
export function focusProfile() {
  document.querySelector<HTMLElement>('.shell-profile-trigger')?.focus()
}

export function setupRailLabel(model: SetupCardModel) {
  if (model.kind === 'loading') return 'Setup guide'
  if (model.kind === 'done') return 'Setup guide, finished'
  return `Setup guide, ${SETUP_STEPS[model.stage].short} done. Next: ${SETUP_STEPS[model.stage].title}`
}

export function updateRowLabel(model: UpdateModel) {
  if (model.kind === 'running') return `Updating to ${model.version}`
  if (model.kind === 'failed' || model.kind === 'rollback') return 'Update didn’t finish'
  if (model.kind === 'blocked') return `${model.version} needs a manual update`
  return `Version ${model.version} is out`
}
