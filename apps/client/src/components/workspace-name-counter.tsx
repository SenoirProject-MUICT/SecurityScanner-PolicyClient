/**
 * A quiet countdown beside the workspace name hint. It only appears near the limit, and
 * aria-live is off so a screen reader does not announce a new number on every key press.
 */
export function WorkspaceNameCounter({ length, max = 100 }: { length: number; max?: number }) {
  if (length < max - 20) return null
  const remaining = max - length
  return <span aria-live="off"> · {remaining} character{remaining === 1 ? '' : 's'} left</span>
}
