import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { useWorkspaceJoinCodes, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { useAuth } from '@/stores/auth-store'

/** Read from the member list and join codes, never from what the user has clicked. */
export function useTeamStep(isOwner: boolean) {
  const { t } = useTranslation()
  const { user } = useAuth()
  const members = useWorkspaceMembers()
  const joinCodes = useWorkspaceJoinCodes()
  const [now] = useState(() => Date.now())

  const others = members.members.filter((member) => member.userId !== user?.id && member.status !== 'disabled')
  const invited = others.filter((member) => member.status === 'invited').length
  const people = others.length - invited + 1
  const hasOpenCode = joinCodes.codes.some((code) => !code.revokedAt && Date.parse(code.expiresAt) > now)
  const done = others.length > 0

  return {
    done,
    isLoading: members.isLoading,
    error: members.error,
    hasOpenCode,
    title: done
      ? (people > 1
          ? t('shellCards.setup.teamPeople', { count: people })
          : t(invited === 1 ? 'shellCards.setup.invitationOne' : 'shellCards.setup.invitationMany', { count: invited }))
      : t(isOwner ? 'shellCards.setup.teamInviteTitle' : 'shellCards.setup.teamMeetTitle'),
    detail: members.isLoading ? i18n.t('shellCards.setup.teamChecking')
      : members.error ? i18n.t('shellCards.setup.teamError')
      : hasOpenCode ? i18n.t('shellCards.setup.teamOpenCode')
      : i18n.t('shellCards.setup.teamOnlyYou'),
  }
}
