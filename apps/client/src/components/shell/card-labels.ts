import type { SetupCardModel } from '@/components/shell/setup-card'
import type { useUpdateCard, UpdateCardKind } from '@/libs/shell-cards/use-update-card'
import i18n from '@/libs/i18n'

type UpdateModel = ReturnType<typeof useUpdateCard> & { kind: UpdateCardKind }

export const SETUP_STEPS = {
  policy: { title: 'shellCards.setup.stepPolicyTitle', detail: 'shellCards.setup.stepPolicyDetail', action: 'shellCards.setup.stepPolicyAction', link: 'shellCards.setup.stepPolicyLink' },
  team: { title: 'shellCards.setup.stepTeamTitle', detail: null, action: 'shellCards.setup.stepTeamAction', link: null },
} as const

/** Moves focus to the profile button once a card has gone, so keyboard users are not left on nothing. */
export function focusProfile() {
  document.querySelector<HTMLElement>('.shell-profile-trigger')?.focus()
}

export function setupRailLabel(model: SetupCardModel) {
  if (model.kind === 'loading') return i18n.t('shellCards.setup.guide')
  if (model.kind === 'done') return i18n.t('shellCards.setup.guideFinished')
  return i18n.t('shellCards.setup.railNext', { done: model.done, title: i18n.t(SETUP_STEPS[model.stage].title) })
}

export function updateRowLabel(model: UpdateModel) {
  if (model.kind === 'running') {
    if (model.isServerInstall && model.jobState === 'waiting') {
      return i18n.t(model.waitingSilent ? 'shellCards.update.notStarted' : 'shellCards.update.startingUpdate')
    }
    return i18n.t('shellCards.update.rowRunning', { version: model.version })
  }
  if (model.kind === 'failed' || model.kind === 'rollback') return i18n.t('shellCards.update.rowFailed')
  if (model.kind === 'blocked') return i18n.t(model.isServerInstall ? 'shellCards.update.updateOnServer' : 'shellCards.update.rowBlocked', { version: model.version })
  return i18n.t('shellCards.update.rowAvailable', { version: model.version })
}
