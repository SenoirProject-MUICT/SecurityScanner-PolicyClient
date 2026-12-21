import { useUpdateCard } from '@/libs/shell-cards/use-update-card'

/** On the phone's menu button while an update runs or has failed, as the cards live in the drawer. Setup never adds one. */
export function UpdateAttentionDot() {
  const { kind } = useUpdateCard()
  if (kind !== 'running' && kind !== 'failed' && kind !== 'rollback') return null
  return <span className={`shell-trigger-dot${kind === 'running' ? '' : ' is-alert'}`} data-testid="update-attention-dot" role="img" aria-label={kind === 'running' ? 'An update is running' : 'An update needs attention'} />
}
