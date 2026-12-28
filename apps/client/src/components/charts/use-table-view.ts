import { useState } from 'react'

/** Chart or table: the caller can hold the state (to put the button elsewhere) or leave it here. */
export function useTableView(table?: boolean, onTableChange?: (table: boolean) => void) {
  const [own, setOwn] = useState(false)
  const open = table ?? own
  return [open, () => { setOwn(!open); onTableChange?.(!open) }] as const
}
